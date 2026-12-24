import { isPreviewOnlyConnectedAccount } from "@/lib/accounts/account-state";
import { getMentionLookupCapabilities, hasXMentionLookupScope } from "@/lib/accounts/mention-lookup-capabilities";
import { reserveXMentionLookup } from "@/lib/accounts/x-mention-budget";
import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { appSettings } from "@/lib/config/runtime";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { readMetaError } from "@/lib/oauth/meta-error";
import { allowsPlatform, allowedPlatforms } from "@/lib/outbound-mentions";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { ApiError, BadRequestError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import type { ConnectedAccount } from "@/types";

export type MentionCandidate = { id: string; name: string; username?: string };
type Mode = "search" | "exact";
type Lookup = {
  userId: string;
  workspaceId: string | null;
  actorId?: string;
  canEdit: boolean;
  accountId: string;
  mode: Mode;
  query: string;
  /** The original browser GET is a free LinkedIn-only endpoint. */
  linkedinOnly?: boolean;
};

const X_SEARCH_RESULTS = 5;
const META_GRAPH = "https://graph.facebook.com/v25.0";
const numericId = (id: unknown): id is string => typeof id === "string" && /^\d+$/.test(id);
const xUsername = /^[A-Za-z0-9_]{1,15}$/;
const instagramUsername = /^[A-Za-z0-9_.]{1,30}$/;

async function tokenFor(account: ConnectedAccount) {
  const { account: refreshed, error } = await refreshConnectedAccountIfNeeded(account, { reason: "manual" });
  if (error || refreshed.credentialRefreshBlockedAt || !refreshed.accessToken) {
    throw new BadRequestError("Reconnect this account before looking up tag targets.");
  }
  return refreshed.accessToken;
}

/** Never forward a provider body: some providers include the request URL or an access token in diagnostics. */
async function readProvider<T>(
  url: URL,
  token: string,
  platform: string,
  options: { headers?: Record<string, string>; allowMissing?: boolean } = {},
): Promise<T | undefined> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, ...options.headers },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new ApiError(`${platform} lookup is temporarily unavailable.`, 503);
  });
  if (response.status === 404 && options.allowMissing) return undefined;
  if (response.status === 429 || response.status >= 500) {
    throw new ApiError(
      `${platform} lookup is temporarily unavailable. Try again later.`,
      response.status === 429 ? 429 : 503,
    );
  }
  if (response.status === 402 && platform === "X")
    throw new BadRequestError("X lookup requires available API credits.");
  if (platform === "Instagram" && response.status === 400) {
    const error = await readMetaError(response);
    if (error?.transient) throw new ApiError("Instagram lookup is temporarily unavailable. Try again later.", 503);
    // Business Discovery uses this pair for a missing or undiscoverable target username.
    if (error?.code === 110 && error.subcode === 2_207_013) return undefined;
  }
  if (!response.ok) {
    throw new BadRequestError(
      platform === "Instagram"
        ? "Instagram could not verify this professional account. You can still enter the username manually."
        : `${platform} declined the lookup (HTTP ${response.status}). Verify the account access and search input.`,
    );
  }
  return response.json().catch(() => {
    throw new ApiError(`${platform} returned an invalid lookup response.`, 502);
  });
}

type UserRecord = { id?: string; name?: string; username?: string };

async function xCandidates(account: ConnectedAccount, { userId, mode, query }: Lookup) {
  if (!hasXMentionLookupScope(account.scope))
    throw new BadRequestError("Reconnect this X account with users.read and tweet.read before looking up tag targets.");
  const username = query.replace(/^@/, "");
  const exact = mode === "exact";
  if (exact && !xUsername.test(username)) throw new BadRequestError("Enter an exact X handle of up to 15 characters.");
  if (!exact && (query.length < 2 || query.length > 50 || !/^[\p{L}\p{M}\p{N}\p{Zs}_'’.@&"-]+$/u.test(query)))
    throw new BadRequestError("Enter 2 to 50 characters of an X name or handle.");
  const url = exact
    ? new URL(`https://api.x.com/2/users/by/username/${username}`)
    : new URL("https://api.x.com/2/users/search");
  if (!exact) {
    url.searchParams.set("query", query);
    url.searchParams.set("max_results", String(X_SEARCH_RESULTS));
  }
  const token = await tokenFor(account);
  await reserveXMentionLookup(userId, exact ? 1 : X_SEARCH_RESULTS);
  const response = await readProvider<{ data?: UserRecord | UserRecord[]; errors?: { type?: string }[] }>(
    url,
    token,
    "X",
    { allowMissing: exact },
  );
  if (
    response?.errors?.length &&
    !response.data &&
    !response.errors.every((e) => e.type?.endsWith("/resource-not-found"))
  ) {
    throw new BadRequestError("X could not look up this account. Verify your X access.");
  }
  const data = response?.data;
  const found = Array.isArray(data) ? data : data ? [data] : [];
  return found
    .slice(0, exact ? 1 : X_SEARCH_RESULTS)
    .flatMap(({ id, username: handle, name }) =>
      numericId(id) &&
      typeof handle === "string" &&
      xUsername.test(handle) &&
      typeof name === "string" &&
      name &&
      (!exact || handle.toLowerCase() === username.toLowerCase())
        ? [{ id, username: handle, name }]
        : [],
    );
}

function linkedInProfile(query: string) {
  const match = /^(?:https?:\/\/)?(?:www\.|[a-z]{2}\.)?linkedin\.com\/in\/([^/?#\s]+)\/?(?:[?#][^\s]*)?$/i.exec(query);
  if (!match) throw new BadRequestError("Enter a LinkedIn profile URL such as https://www.linkedin.com/in/username.");
  let slug: string;
  try {
    slug = decodeURIComponent(match[1]);
  } catch {
    throw new BadRequestError("Enter a valid LinkedIn profile URL.");
  }
  if (!/^[\p{L}\p{N}_-]{1,100}$/u.test(slug)) throw new BadRequestError("Enter a valid LinkedIn profile URL.");
  return slug;
}

async function linkedInCandidates(account: ConnectedAccount, { mode, query }: Lookup) {
  if (!getMentionLookupCapabilities(account).canSearchMentionFollowers)
    throw new BadRequestError("Reconnect this LinkedIn Page with follower search permission.");
  const slug = mode === "exact" ? linkedInProfile(query) : undefined;
  if (
    !slug &&
    (query.length < 3 ||
      query.length > 100 ||
      !/^[\p{L}\p{M}'’ .-]+$/u.test(query) ||
      /['’ .-]{2}/u.test(query) ||
      / .* /u.test(query) ||
      (/[ .]/u.test(query) && query.length < 6))
  ) {
    throw new BadRequestError(
      "Enter a LinkedIn follower name of at least three letters, or six characters with a space or period.",
    );
  }
  const url = new URL(
    slug ? "https://api.linkedin.com/rest/vanityUrl" : "https://api.linkedin.com/rest/peopleTypeahead",
  );
  url.searchParams.set("organization", account.platformAccountId);
  url.searchParams.set("q", slug ? "vanityUrlAsOrganization" : "organizationFollowers");
  if (slug) url.searchParams.set("vanityUrl", `https://www.linkedin.com/in/${encodeURIComponent(slug)}`);
  else url.searchParams.set("keywords", query);
  const result = await readProvider<{ elements?: { member?: string; firstName?: string; lastName?: string }[] }>(
    url,
    await tokenFor(account),
    "LinkedIn",
    {
      headers: { "Linkedin-Version": "202606", "X-Restli-Protocol-Version": "2.0.0" },
    },
  );
  return (result?.elements ?? []).slice(0, slug ? 1 : 10).flatMap(({ member: id, firstName, lastName }) => {
    const name = [firstName, lastName].filter((part) => typeof part === "string" && part).join(" ");
    // The vanity finder can return a URN alone. Keep the slug for display only.
    return typeof id === "string" && /^urn:li:person:[\w-]+$/.test(id) && (name || slug)
      ? [{ id, name, ...(slug && { username: slug }) }]
      : [];
  });
}

async function instagramCandidates(account: ConnectedAccount, { mode, query }: Lookup) {
  const username = query.replace(/^@/, "");
  if (mode !== "exact" || !instagramUsername.test(username))
    throw new BadRequestError("Enter the exact Instagram username of a business or creator account.");
  if (!getMentionLookupCapabilities(account).canLookupInstagramHandles || !numericId(account.platformAccountId))
    throw new BadRequestError(
      "This connection cannot verify Instagram profiles. Enter the username manually or reconnect with Unified Login and insights access.",
    );
  const url = new URL(`${META_GRAPH}/${account.platformAccountId}`);
  url.searchParams.set("fields", `business_discovery.username(${username}){id,username,name}`);
  const result = await readProvider<{ business_discovery?: UserRecord }>(url, await tokenFor(account), "Instagram");
  const user = result?.business_discovery;
  if (
    !user ||
    !numericId(user.id) ||
    typeof user.username !== "string" ||
    user.username.toLowerCase() !== username.toLowerCase()
  )
    return [];
  return [
    { id: user.id, username: user.username, name: (typeof user.name === "string" && user.name) || user.username },
  ];
}

async function facebookCandidates(account: ConnectedAccount, { mode, query }: Lookup) {
  if (mode !== "search" || query.length < 2 || query.length > 100)
    throw new BadRequestError("Enter 2 to 100 characters of a Facebook Page name.");
  if (!getMentionLookupCapabilities(account).canSearchFacebookPages)
    throw new BadRequestError("Facebook Page search is unavailable. Select a connected Page or enter its ID.");
  // Hosted Facebook connections store Page tokens, not the user tokens accepted by /pages/search.
  const token = `${appSettings.FACEBOOK_CLIENT_ID}|${appSettings.FACEBOOK_CLIENT_SECRET}`;
  const url = new URL(`${META_GRAPH}/pages/search`);
  url.search = new URLSearchParams({ q: query, fields: "id,name", limit: "10" }).toString();
  const result = await readProvider<{ data?: UserRecord[] }>(url, token, "Facebook");
  return (result?.data ?? [])
    .slice(0, 10)
    .flatMap(({ id, name }) => (numericId(id) && typeof name === "string" && name ? [{ id, name }] : []));
}

/** Callers resolve workspace membership and the account owner before invoking the provider. */
export async function lookupMentionCandidates(input: Lookup): Promise<{ candidates: MentionCandidate[] }> {
  const { accountId, userId, workspaceId, linkedinOnly } = input;
  const query = input.query.trim();
  if (!query || query.length > 300 || (input.mode !== "search" && input.mode !== "exact"))
    throw new BadRequestError("Enter a valid tag lookup query and mode.");
  const stored = await prisma.connectedAccount.findFirst({
    where: { id: accountId, userId, workspaceId, ...(linkedinOnly && { platform: "linkedin" }) },
  });
  if (!stored) throw new NotFoundError("Account not found");
  if (!(await allowsPlatform(allowedPlatforms, userId, stored.platform, input.actorId)))
    throw new ForbiddenError("Mentions are disabled on this platform.");
  const account = decryptConnectedAccountSecrets(stored);
  if (isPreviewOnlyConnectedAccount(account))
    throw new BadRequestError("Connect this account before looking up tag targets.");
  const usesPaidXLookup = account.platform === "x" || account.platform === "twitter";
  if (usesPaidXLookup && !input.canEdit)
    throw new ForbiddenError("Only workspace authors can use billable X account lookups.");
  if (!linkedinOnly && (!workspaceId || usesPaidXLookup)) {
    await assertActiveSubscription(userId, {
      action: "mention_candidate_lookup",
      connectedAccountId: accountId,
      platform: account.platform,
    });
  }
  const args = { ...input, query };
  switch (account.platform) {
    case "twitter":
    case "x": {
      return { candidates: await xCandidates(account, args) };
    }
    case "linkedin": {
      return { candidates: await linkedInCandidates(account, args) };
    }
    case "facebook": {
      return { candidates: await facebookCandidates(account, args) };
    }
    case "instagram": {
      return { candidates: await instagramCandidates(account, args) };
    }
    default: {
      throw new BadRequestError("This platform does not support tag target lookup.");
    }
  }
}
