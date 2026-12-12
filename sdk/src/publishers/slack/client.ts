import { record, string, type JsonRecord } from "../../social/shared";

import type { SlackOptionsWithCredentials } from "../../types/post";

export type SlackCredentials = SlackOptionsWithCredentials["credentials"];
type Installation = Pick<SlackCredentials, "botToken" | "teamId" | "botUserId" | "installerId">;
type Method =
  | "auth.test"
  | "users.conversations"
  | "conversations.info"
  | "conversations.replies"
  | "reactions.get"
  | "reactions.add"
  | "chat.postMessage"
  | "files.getUploadURLExternal"
  | "files.completeUploadExternal"
  | "files.info";

const reasons: Record<number, string> = {
  0: "Slack did not confirm delivery. Check the channel before retrying.",
  400: "Slack rejected this message or attachment. Check the content and file limits.",
  401: "Reconnect the Slack app with a valid workspace bot token.",
  403: "Check the Slack channel membership, sharing settings and app permissions.",
  404: "Slack could not find this channel, message or thread.",
  429: "Slack rate limit reached. Wait before trying again.",
  503: "Slack could not confirm the requested data.",
};
export class SlackError extends Error {
  readonly response: { status: number };
  constructor(
    status: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(reasons[status] ?? reasons[503]);
    this.response = { status };
  }
}
function statusFor(error: unknown) {
  if (typeof error !== "string") return;
  if (["invalid_auth", "account_inactive", "token_revoked", "token_expired", "not_authed"].includes(error)) return 401;
  if (
    [
      "missing_scope",
      "not_in_channel",
      "no_permission",
      "restricted_action",
      "is_archived",
      "not_allowed_token_type",
      "access_denied",
      "restricted_action_read_only_channel",
      "file_uploads_disabled",
    ].includes(error)
  )
    return 403;
  if (["message_not_found", "thread_not_found", "channel_not_found", "file_not_found"].includes(error)) return 404;
  if (["ratelimited", "rate_limited"].includes(error)) return 429;
  if (
    [
      "invalid_arguments",
      "invalid_arg_name",
      "invalid_cursor",
      "invalid_ts_latest",
      "invalid_blocks",
      "msg_too_long",
      "no_text",
      "too_many_attachments",
      "file_upload_size_restricted",
      "file_too_large",
      "invalid_file",
      "bad_timestamp",
      "invalid_name",
    ].includes(error)
  )
    return 400;
}

// Keep the bot credential on the fixed Web API host. The separately signed
// upload URL gets only file bytes. Never propagate raw provider error bodies.
export async function slackApi(
  botToken: string,
  method: Method,
  fields: JsonRecord = {},
  signal?: AbortSignal,
): Promise<JsonRecord> {
  if (typeof botToken !== "string" || !/^xoxb-[A-Za-z0-9_-]+$/u.test(botToken)) throw new SlackError(401);
  const write =
    method === "chat.postMessage" || method === "files.completeUploadExternal" || method === "reactions.add";
  const json = write;
  const read = [
    "users.conversations",
    "conversations.info",
    "conversations.replies",
    "reactions.get",
    "files.info",
  ].includes(method);
  const deadline = AbortSignal.timeout(method === "files.completeUploadExternal" ? 60_000 : 12_000);
  const params = new URLSearchParams(Object.entries(fields).map(([key, value]) => [key, String(value)]));
  const url = new URL("https://slack.com/api/" + method);
  if (read) url.search = params.toString();
  const payload = json ? JSON.stringify(fields) : params.toString();
  const fallback = write ? 0 : 503;
  try {
    const response = await fetch(url, {
      method: read ? "GET" : "POST",
      headers: {
        Authorization: "Bearer " + botToken,
        ...(!read && { "Content-Type": json ? "application/json" : "application/x-www-form-urlencoded" }),
      },
      body: read ? undefined : payload,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      redirect: "error",
      cache: "no-store",
    });
    if (response.status === 429) {
      const after = Number(response.headers.get("retry-after"));
      throw new SlackError(429, Number.isSafeInteger(after) && after > 0 ? after : 60);
    }
    if (!response.ok) throw new SlackError([400, 401, 403, 404].includes(response.status) ? response.status : fallback);
    const data = record(await response.json());
    if (data.ok === true || (method === "reactions.add" && data.error === "already_reacted")) return data;
    throw new SlackError(statusFor(data.error) ?? fallback);
  } catch (error) {
    if (error instanceof SlackError) throw error;
    signal?.throwIfAborted();
    throw new SlackError(fallback);
  }
}

export function slackAccountId({
  teamId,
  channelId,
  isPrivate,
}: Pick<SlackCredentials, "teamId" | "channelId" | "isPrivate">) {
  return [teamId, channelId, isPrivate ? "private" : "public"].join(":");
}
const channelIdPattern = /^[CG][A-Z0-9]{5,31}$/u;
const userPattern = /^[UW][A-Z0-9]{5,31}$/u;
export function isSlackTs(value: unknown): value is string {
  return typeof value === "string" && /^\d{10,11}\.\d{6}$/u.test(value);
}
export function slackTime(ts: string) {
  return new Date(Math.trunc(Number(ts) * 1000)).toISOString();
}
async function authenticate(c: Installation, signal?: AbortSignal) {
  if (!/^T[A-Z0-9]{5,31}$/u.test(c.teamId) || (c.installerId !== undefined && !userPattern.test(c.installerId)))
    throw new SlackError(401);
  const auth = await slackApi(c.botToken, "auth.test", {}, signal);
  if (
    auth.team_id !== c.teamId ||
    auth.is_enterprise_install === true ||
    typeof auth.user_id !== "string" ||
    !userPattern.test(auth.user_id) ||
    typeof auth.bot_id !== "string" ||
    !/^B[A-Z0-9]{5,31}$/u.test(auth.bot_id) ||
    (c.botUserId !== undefined && c.botUserId !== auth.user_id)
  )
    throw new SlackError(401);
  const team = string(auth.team) ?? c.teamId;
  const origin =
    typeof auth.url === "string" && /^https:\/\/[a-z\d-]+\.slack\.com\/?$/iu.test(auth.url)
      ? new URL(auth.url).origin
      : undefined;
  return { team, teamId: c.teamId, botUserId: auth.user_id, botId: auth.bot_id, origin };
}

function eligible(channel: JsonRecord, teamId: string) {
  return (
    typeof channel.id === "string" &&
    channelIdPattern.test(channel.id) &&
    Boolean(string(channel.name)) &&
    (channel.is_channel === true || channel.is_group === true) &&
    channel.is_im !== true &&
    channel.is_mpim !== true &&
    channel.is_archived === false &&
    channel.is_frozen !== true &&
    (!Array.isArray(channel.shared_team_ids) || channel.shared_team_ids.every((id) => id === teamId)) &&
    (!Array.isArray(channel.pending_connected_team_ids) || channel.pending_connected_team_ids.length === 0) &&
    typeof channel.is_private === "boolean" &&
    channel.is_shared === false &&
    channel.is_ext_shared !== true &&
    channel.is_org_shared !== true &&
    (!Array.isArray(channel.pending_shared) || channel.pending_shared.length === 0) &&
    channel.is_pending_ext_shared !== true &&
    (!channel.context_team_id || channel.context_team_id === teamId)
  );
}

async function memberChannels(c: Installation, user?: string, signal?: AbortSignal, findId?: string) {
  const channels = new Map<string, JsonRecord>();
  let cursor: string | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const data = await slackApi(
      c.botToken,
      "users.conversations",
      {
        types: "public_channel,private_channel",
        exclude_archived: true,
        limit: 200,
        ...(user && { user }),
        ...(cursor && { cursor }),
      },
      signal,
    );
    if (!Array.isArray(data.channels)) throw new SlackError(503);
    for (const entry of data.channels) {
      const channel = record(entry);
      if (eligible(channel, c.teamId)) channels.set(String(channel.id), channel);
    }
    cursor = string(record(data.response_metadata).next_cursor);
    if (!cursor || (findId && channels.has(findId))) return channels;
    if (seen.has(cursor)) break;
    seen.add(cursor);
  }
  throw new SlackError(503);
}
function details(auth: Awaited<ReturnType<typeof authenticate>>, channel: JsonRecord, installerId?: string) {
  const metadata = {
    channelId: String(channel.id),
    teamId: auth.teamId,
    botUserId: auth.botUserId,
    isPrivate: channel.is_private === true,
    ...(installerId && { installerId }),
  };
  return {
    id: slackAccountId(metadata),
    username: String(channel.name),
    displayName: (metadata.isPrivate ? "🔒 " : "") + "#" + String(channel.name) + " · " + auth.team,
    metadata,
  };
}

// A workspace-wide bot can belong to private channels the installer cannot see.
// Return only the intersection, including on reconnect, before revealing names.
export async function listSlackChannels(
  c: Installation & { installerId: string; botUserId: string },
  signal?: AbortSignal,
) {
  if (!c.installerId || !c.botUserId) throw new SlackError(401);
  const auth = await authenticate(c, signal);
  const bot = await memberChannels(c, undefined, signal);
  if (bot.size === 0) return [];
  const user = await memberChannels(c, c.installerId, signal);
  return [...bot.entries()]
    .filter(([id, channel]) => user.get(id)?.is_private === channel.is_private)
    .map(([, channel]) => details(auth, channel, c.installerId))
    .sort((a, b) => a.username.localeCompare(b.username));
}
export async function slackChannel(c: SlackCredentials, signal?: AbortSignal) {
  if (!channelIdPattern.test(c.channelId)) throw new SlackError(403);
  const auth = await authenticate(c, signal);
  const response = await slackApi(
    c.botToken,
    "conversations.info",
    { channel: c.channelId, include_num_members: true },
    signal,
  );
  const channel = record(response.channel);
  if (
    channel.id !== c.channelId ||
    !eligible(channel, c.teamId) ||
    channel.is_member === false ||
    channel.is_private !== (c.isPrivate ?? false)
  )
    throw new SlackError(403);
  if (channel.is_member !== true) {
    // Older channel shapes can omit is_member. Verify via bot memberships.
    const memberships = await memberChannels(c, undefined, signal, c.channelId);
    if (memberships.get(c.channelId)?.is_private !== channel.is_private) throw new SlackError(403);
  }
  if (c.installerId) {
    const memberships = await memberChannels(c, c.installerId, signal, c.channelId);
    if (memberships.get(c.channelId)?.is_private !== channel.is_private) throw new SlackError(403);
  }
  return { auth, channel, ...details(auth, channel, c.installerId) };
}
export type SlackDestination = Awaited<ReturnType<typeof slackChannel>>;
export async function verifySlackConnection(c: SlackCredentials, signal?: AbortSignal) {
  const { id, username, displayName, metadata } = await slackChannel(c, signal);
  return { id, username, displayName, metadata };
}
export function slackLink(dest: SlackDestination, ts: string) {
  return dest.auth.origin
    ? dest.auth.origin + "/archives/" + dest.metadata.channelId + "/p" + ts.replace(".", "")
    : undefined;
}
export function messageId(channel: string, ts: string) {
  return channel + ":" + ts;
}
export function parseMessageId(channel: string, id: string) {
  const [ch, ts, ...extra] = id.split(":");
  if (ch !== channel || !isSlackTs(ts) || extra.length > 0) throw new SlackError(404);
  return ts;
}
export async function getSlackMessage(c: SlackCredentials, ts: string, signal?: AbortSignal) {
  const result = await slackApi(
    c.botToken,
    "reactions.get",
    { channel: c.channelId, timestamp: ts, full: true },
    signal,
  );
  const msg = record(result.message);
  if (
    result.type !== "message" ||
    result.channel !== c.channelId ||
    msg.ts !== ts ||
    msg.type !== "message" ||
    msg.subtype === "message_deleted"
  )
    throw new SlackError(404);
  return msg;
}
export async function getSlackRoot(c: SlackCredentials, dest: SlackDestination, id: string, signal?: AbortSignal) {
  const ts = parseMessageId(c.channelId, id);
  const msg = await getSlackMessage(c, ts, signal);
  if (
    (msg.thread_ts && msg.thread_ts !== ts) ||
    (msg.user !== dest.auth.botUserId && msg.bot_id !== dest.auth.botId) ||
    (msg.bot_id && msg.bot_id !== dest.auth.botId)
  )
    throw new SlackError(404);
  return { ts, msg };
}
export function reactionCount(msg: JsonRecord) {
  const reactions = msg.reactions ?? [];
  if (!Array.isArray(reactions)) throw new SlackError(503);
  let total = 0;
  for (const entry of reactions) {
    const count = record(entry).count;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) throw new SlackError(503);
    total += count;
  }
  return total;
}

export async function postSlackText(c: SlackCredentials, text: string, threadTs?: string) {
  const result = await slackApi(c.botToken, "chat.postMessage", {
    channel: c.channelId,
    text,
    parse: "none",
    mrkdwn: false,
    unfurl_links: false,
    unfurl_media: false,
    ...(threadTs && { thread_ts: threadTs, reply_broadcast: false }),
  });
  const msg = record(result.message);
  if (
    result.channel !== c.channelId ||
    !isSlackTs(result.ts) ||
    (msg.ts !== undefined && msg.ts !== result.ts) ||
    (threadTs && (msg.thread_ts !== threadTs || result.ts === threadTs)) ||
    (!threadTs && msg.thread_ts && msg.thread_ts !== result.ts)
  )
    throw new SlackError(0);
  return result.ts;
}
