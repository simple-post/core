import axios from "axios";

import { isRecord, record, string, type JsonRecord } from "../../social/shared";
import { publicInstanceLookup, publicInstanceOrigin } from "../../utils/public-instance";

import type { LemmyOptionsWithCredentials } from "../../types/post";

export type LemmyCredentials = LemmyOptionsWithCredentials["credentials"];
type Version = "v3" | "v4";

export function id(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function parseId(value: unknown): number | undefined {
  return typeof value === "string" && /^[1-9]\d{0,14}$/u.test(value) ? Number(value) : undefined;
}

const messages: Record<number, string> = {
  400: "Lemmy rejected the request. Check the content and community rules.",
  401: "Check the Lemmy login or reconnect the account.",
  403: "Lemmy denied access to this community or action.",
  404: "Lemmy could not find this community, post or comment.",
  413: "The attachment exceeds this Lemmy server's limit.",
  429: "Lemmy rate limit reached. Try again later.",
};
export class LemmyError extends Error {
  readonly response: { status: number };
  constructor(status: number) {
    super(messages[status] ?? "Lemmy did not confirm the request.");
    this.response = { status };
  }
}

// Never follow redirects, forward a bearer to the community's server or
// include the provider response or Axios request (which hold secrets) in errors.
async function request(
  instanceUrl: string,
  path: string,
  accessToken?: string,
  body?: JsonRecord | FormData,
  signal?: AbortSignal,
): Promise<JsonRecord> {
  const origin = publicInstanceOrigin(instanceUrl, "Lemmy");
  const timeout = body instanceof FormData ? 60_000 : 15_000;
  const deadline = AbortSignal.timeout(timeout);
  const response = await axios
    .request<unknown>({
      url: origin + path,
      method: body ? "POST" : "GET",
      headers: { Accept: "application/json", ...(accessToken && { Authorization: "Bearer " + accessToken }) },
      data: body,
      proxy: false,
      maxRedirects: 0,
      lookup: publicInstanceLookup,
      timeout,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      maxBodyLength: 22 * 1024 * 1024,
      maxContentLength: 8 * 1024 * 1024,
      validateStatus: () => true,
    })
    .catch(() => {
      signal?.throwIfAborted();
      throw new LemmyError(0);
    });
  if (response.status < 200 || response.status >= 300) throw new LemmyError(response.status);
  if (!isRecord(response.data) || response.data.error) throw new LemmyError(0);
  return response.data;
}

async function currentUser(origin: string, accessToken: string, apiVersion?: Version, signal?: AbortSignal) {
  if (!accessToken || /\s/u.test(accessToken)) throw new LemmyError(401);
  if (apiVersion !== "v4") {
    try {
      const site = await request(origin, "/api/v3/site", accessToken, undefined, signal);
      // Lemmy 1.0 can expose a compatibility v3 site endpoint. Use native
      // account, cursor, upload and voting semantics once the server upgrades.
      if (!string(site.version)?.startsWith("1.")) return { user: record(site.my_user), apiVersion: "v3" as const };
    } catch (error) {
      // Only a missing read endpoint can indicate an upgrade. Never replay a write.
      if (!(error instanceof LemmyError && error.response.status === 404)) throw error;
    }
  }
  return { user: await request(origin, "/api/v4/account", accessToken, undefined, signal), apiVersion: "v4" as const };
}

export async function loginLemmy(input: { instanceUrl: string; username: string; password: string; totp?: string }) {
  const origin = publicInstanceOrigin(input.instanceUrl, "Lemmy");
  const site = await request(origin, "/api/v3/site").catch((error) => {
    if (error instanceof LemmyError && error.response.status === 404) return request(origin, "/api/v4/site");
    throw error;
  });
  const version = string(site.version);
  if (!version || !isRecord(site.site_view) || !/^(?:0\.19\.|1\.)/u.test(version)) throw new LemmyError(400);
  const path = version.startsWith("0.") ? "/api/v3/user/login" : "/api/v4/account/auth/login";
  const data = await request(origin, path, undefined, {
    username_or_email: input.username,
    password: input.password,
    ...(version.startsWith("1.") && { stay_logged_in: true }),
    ...(input.totp && { totp_2fa_token: input.totp }),
  });
  if (!string(data.jwt)) throw new LemmyError(401);
  return String(data.jwt);
}

function normalizedCommunity(input: string, origin: string) {
  const raw = input.trim().toLowerCase().replace(/^!/u, "");
  if (!/^[a-z0-9_]{1,64}(?:@[a-z0-9.-]{1,253})?$/u.test(raw)) throw new LemmyError(400);
  const [name, host] = raw.split("@");
  const local = new URL(origin).hostname;
  if (host) publicInstanceOrigin("https://" + host, "Lemmy");
  return { name, host: host ?? local, lookup: host && host !== local ? raw : name };
}

export async function verifyLemmyConnection(credentials: LemmyCredentials, signal?: AbortSignal) {
  const instanceUrl = publicInstanceOrigin(credentials.instanceUrl, "Lemmy");
  const destination = normalizedCommunity(credentials.community, instanceUrl);
  const { user, apiVersion } = await currentUser(instanceUrl, credentials.accessToken, credentials.apiVersion, signal);
  const view = record(user.local_user_view);
  const person = record(view.person);
  const personId = person.id;
  const name = string(person.name);
  if (
    !name ||
    !id(personId) ||
    person.local !== true ||
    person.banned ||
    view.banned ||
    person.deleted ||
    (credentials.personId !== undefined && credentials.personId !== personId)
  )
    throw new LemmyError(401);
  const data = await request(
    instanceUrl,
    "/api/" + apiVersion + "/community?name=" + encodeURIComponent(destination.lookup),
    credentials.accessToken,
    undefined,
    signal,
  );
  const communityView = record(data.community_view);
  const community = record(communityView.community);
  const communityId = community.id;
  const actor = string(community.actor_id) ?? string(community.ap_id);
  if (
    !id(communityId) ||
    !actor ||
    !URL.canParse(actor) ||
    new URL(actor).origin !== "https://" + destination.host ||
    string(community.name)?.toLowerCase() !== destination.name ||
    community.deleted ||
    community.removed ||
    community.local_removed ||
    (credentials.communityId !== undefined && credentials.communityId !== communityId)
  )
    throw new LemmyError(404);
  const actions = record(communityView.community_actions);
  if (communityView.banned_from_community || actions.received_ban_at || communityView.blocked || actions.blocked_at)
    throw new LemmyError(403);
  const moderator =
    Array.isArray(data.moderators) && data.moderators.some((row) => record(record(row).moderator).id === personId);
  const username = name + "@" + new URL(instanceUrl).hostname;
  const label = destination.name + "@" + destination.host;
  return {
    id: instanceUrl + "#" + personId + "/" + communityId,
    username,
    displayName: "!" + label + " · " + username,
    metadata: { instanceUrl, personId, communityId, community: label, apiVersion },
    restricted:
      community.posting_restricted_to_mods === true &&
      !moderator &&
      !communityView.can_mod &&
      !record(view.local_user).admin,
    sensitive: community.nsfw === true,
    postCount: apiVersion === "v3" ? record(view.counts).post_count : person.post_count,
    commentCount: apiVersion === "v3" ? record(view.counts).comment_count : person.comment_count,
  };
}

export type LemmySession = Awaited<ReturnType<typeof verifyLemmyConnection>>["metadata"] & { accessToken: string };

export function lemmyRequest(
  session: LemmySession,
  endpoint: string,
  body?: JsonRecord | FormData,
  signal?: AbortSignal,
) {
  const path =
    endpoint === "image" && session.apiVersion === "v3"
      ? "/pictrs/image"
      : "/api/" + session.apiVersion + "/" + endpoint;
  return request(session.instanceUrl, path, session.accessToken, body, signal);
}

export function ownedPost(session: LemmySession, row: JsonRecord, expected?: number) {
  const post = record(row.post);
  if (
    !id(post.id) ||
    (expected !== undefined && post.id !== expected) ||
    post.community_id !== session.communityId ||
    post.creator_id !== session.personId ||
    post.removed ||
    post.deleted ||
    post.scheduled_publish_time_at
  )
    throw new LemmyError(404);
  return post;
}
