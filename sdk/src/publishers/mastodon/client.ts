import { randomUUID } from "node:crypto";
import dns from "node:dns";
import { isIP } from "node:net";

import axios from "axios";
import ipaddr from "ipaddr.js";

import { isRecord, string } from "../../social/shared";
import { withTransientRetry } from "../../utils/transient-retry";

import type { JsonRecord } from "../../social/shared";
import type { MastodonOptions } from "../../types/post";
import type { AxiosRequestConfig } from "axios";
import type FormData from "form-data";

export type MastodonCredentials = NonNullable<MastodonOptions["credentials"]>;
export const mastodonId = (id: unknown): id is string => typeof id === "string" && /^\d{1,32}$/u.test(id);

export function normalizeMastodonInstance(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    !/^https:\/\/[^/\\\s?#@]+\/?$/iu.test(value) ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    isIP(url.hostname.replaceAll(/^\[|\]$/gu, "")) ||
    !url.hostname.includes(".") ||
    /(?:^|\.)(?:localhost|local|internal|onion)\.?$/iu.test(url.hostname)
  ) {
    throw new Error("Provide your Mastodon server’s public HTTPS origin.");
  }
  return url.origin;
}

// Validate all answers at socket connection time. Never send credentials through a
// proxy, follow a redirect or issue a second, unchecked DNS lookup.
export const mastodonLookup: NonNullable<AxiosRequestConfig["lookup"]> = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, answers) => {
    if (error) return callback(error, []);
    if (
      answers.length === 0 ||
      answers.some(({ address }) => !ipaddr.isValid(address) || ipaddr.process(address).range() !== "unicast")
    ) {
      return callback(new Error("Mastodon server did not resolve to a public address."), []);
    }
    callback(null, answers as Parameters<typeof callback>[1]);
  });
};

export function mastodonLink(value: unknown): string | undefined {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password) return undefined;
  return url.href;
}

export class MastodonFailure extends Error {
  constructor(
    public readonly statusCode?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super("Mastodon did not return a usable response.");
  }
}

async function request(
  credentials: MastodonCredentials,
  path: string,
  { data, signal, key }: { data?: JsonRecord | FormData; signal?: AbortSignal; key?: string } = {},
) {
  const origin = normalizeMastodonInstance(credentials.instanceUrl);
  const timeout = path === "v2/media" ? 90_000 : 15_000;
  const deadline = AbortSignal.timeout(timeout);
  try {
    const response = await axios.request<unknown>({
      url: `${origin}/api/${path}`,
      method: data ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        Accept: "application/json",
        ...(key && { "Idempotency-Key": key }),
      },
      data,
      lookup: mastodonLookup,
      proxy: false,
      maxRedirects: 0,
      maxContentLength: path.endsWith("/context") ? 16_777_216 : 1_048_576,
      maxBodyLength: 105_906_176,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      timeout,
      validateStatus: () => true,
    });
    if (response.status < 200 || response.status >= 300) {
      const after = Number(response.headers?.["retry-after"]);
      throw new MastodonFailure(response.status, Number.isFinite(after) && after > 0 ? after : undefined);
    }
    return { data: response.data, link: string(response.headers?.link) };
  } catch (error) {
    // Axios errors and provider bodies may contain the user's access token.
    if (error instanceof MastodonFailure) throw error;
    signal?.throwIfAborted();
    throw new MastodonFailure();
  }
}

export async function mastodonRequest(...args: Parameters<typeof request>): Promise<JsonRecord> {
  const { data } = await request(...args);
  if (!isRecord(data)) throw new MastodonFailure();
  return data;
}

export async function mastodonQuotes(auth: MastodonCredentials, id: string, limit: number, cursor?: string) {
  const path = `v1/statuses/${id}/quotes`;
  const { data, link } = await request(auth, `${path}?limit=${limit}${cursor ? "&max_id=" + cursor : ""}`);
  if (!Array.isArray(data)) throw new MastodonFailure();
  // Extract the pagination parameter only. Never fetch the provider's Link URL.
  const next = link?.match(/<([^>]+)>;\s*rel="next"/iu)?.[1];
  const url = next && URL.canParse(next) ? new URL(next) : undefined;
  const maxId =
    url && url.origin === auth.instanceUrl && url.pathname === `/api/${path}` ? url.searchParams.get("max_id") : null;
  return { data, nextCursor: mastodonId(maxId) ? maxId : undefined };
}

export async function verifyMastodonAccount(credentials: MastodonCredentials, signal?: AbortSignal) {
  const instanceUrl = normalizeMastodonInstance(credentials.instanceUrl);
  if (!credentials.accessToken.trim() || /\s/u.test(credentials.accessToken)) throw new MastodonFailure(401);
  const account = await mastodonRequest(credentials, "v1/accounts/verify_credentials", { signal });
  if (!mastodonId(account.id) || typeof account.username !== "string" || !/^\w{1,64}$/u.test(account.username)) {
    throw new MastodonFailure();
  }
  const username = `${account.username}@${new URL(instanceUrl).hostname}`;
  return {
    instanceUrl,
    platformAccountId: `${instanceUrl}#${account.id}`,
    username,
    displayName: string(account.display_name)?.slice(0, 200) || username,
    profilePicture: mastodonLink(account.avatar_static),
    followers: account.followers_count,
    following: account.following_count,
    posts: account.statuses_count,
  };
}

export async function createMastodonStatus(credentials: MastodonCredentials, data: JsonRecord) {
  // Mastodon deduplicates status creation by key for one hour.
  const key = randomUUID();
  return withTransientRetry(() => mastodonRequest(credentials, "v1/statuses", { data, key }), {
    deadline: Date.now() + 35_000,
    shouldRetry: (error) => error instanceof MastodonFailure && [502, 503, 504].includes(error.statusCode ?? 0),
  });
}
