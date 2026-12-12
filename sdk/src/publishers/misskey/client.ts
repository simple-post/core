import axios from "axios";

import { isRecord, record, string } from "../../social/shared";
import { httpsLink, publicInstanceLookup, publicInstanceOrigin } from "../../utils/public-instance";

import type { JsonRecord } from "../../social/shared";
import type { MisskeyOptions } from "../../types/post";
import type FormData from "form-data";

export type MisskeyCredentials = NonNullable<MisskeyOptions["credentials"]>;
export const misskeyId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/u.test(id);
export const misskeyOrigin = (value: string) => publicInstanceOrigin(value, "Misskey");
export const noteLink = (auth: MisskeyCredentials, id: string) => `${misskeyOrigin(auth.instanceUrl)}/notes/${id}`;

type Endpoint =
  | "i"
  | "meta"
  | "notes/create"
  | "notes/show"
  | "notes/replies"
  | "notes/renotes"
  | "notes/reactions/create"
  | "drive/files/create";
export class MisskeyFailure extends Error {
  constructor(
    public readonly statusCode?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super("Misskey did not return a usable response.");
  }
}

async function request(
  auth: MisskeyCredentials,
  endpoint: Endpoint,
  data: JsonRecord | FormData,
  signal?: AbortSignal,
) {
  const origin = misskeyOrigin(auth.instanceUrl);
  if (!auth.accessToken || /\s/u.test(auth.accessToken)) throw new MisskeyFailure(401);
  const timeout = endpoint === "drive/files/create" ? 90_000 : 15_000;
  const deadline = AbortSignal.timeout(timeout);
  try {
    // All endpoints (including reads) use POST. There is no documented
    // idempotency key for notes/create, so never retry an uncertain write.
    const response = await axios.request<unknown>({
      url: `${origin}/api/${endpoint}`,
      method: "POST",
      data,
      headers: { Authorization: `Bearer ${auth.accessToken}`, Accept: "application/json" },
      lookup: publicInstanceLookup,
      proxy: false,
      maxRedirects: 0,
      timeout,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      maxBodyLength: 101 * 1024 * 1024,
      maxContentLength: 8 * 1024 * 1024,
      validateStatus: () => true,
    });
    if (response.status < 200 || response.status >= 300 || isRecord(record(response.data).error)) {
      const after = Number(response.headers?.["retry-after"]);
      const code = record(record(response.data).error).code;
      let status = response.status;
      if (code === "NO_SUCH_NOTE") status = 404;
      if (code === "RATE_LIMIT_EXCEEDED") status = 429;
      throw new MisskeyFailure(status, Number.isFinite(after) && after > 0 ? after : undefined);
    }
    return response;
  } catch (error) {
    if (error instanceof MisskeyFailure) throw error;
    signal?.throwIfAborted();
    // Never propagate raw axios errors or response bodies containing a token.
    throw new MisskeyFailure();
  }
}

export async function misskeyObject(
  auth: MisskeyCredentials,
  endpoint: "i" | "meta" | "notes/create" | "notes/show" | "drive/files/create",
  data: JsonRecord | FormData = {},
  signal?: AbortSignal,
) {
  const response = await request(auth, endpoint, data, signal);
  if (!isRecord(response.data)) throw new MisskeyFailure();
  return response.data;
}

export async function misskeyPage(
  auth: MisskeyCredentials,
  endpoint: "notes/replies" | "notes/renotes",
  noteId: string,
  limit: number,
  untilId?: string,
) {
  const { data } = await request(auth, endpoint, { noteId, limit, ...(untilId && { untilId }) });
  if (!Array.isArray(data)) throw new MisskeyFailure();
  return data.map((item) => record(item));
}

export async function reactToNote(auth: MisskeyCredentials, noteId: string) {
  const { status } = await request(auth, "notes/reactions/create", { noteId, reaction: "❤" });
  if (status !== 204) throw new MisskeyFailure();
}

export async function readNote(auth: MisskeyCredentials, noteId: string, signal?: AbortSignal) {
  if (!misskeyId(noteId)) throw new MisskeyFailure(400);
  const note = await misskeyObject(auth, "notes/show", { noteId }, signal);
  if (note.id !== noteId || note.isHidden) throw new MisskeyFailure(404);
  return note;
}

export async function verifyMisskeyAccount(credentials: MisskeyCredentials, signal?: AbortSignal) {
  const instanceUrl = misskeyOrigin(credentials.instanceUrl);
  const account = await misskeyObject(credentials, "i", {}, signal);
  if (
    !misskeyId(account.id) ||
    typeof account.username !== "string" ||
    !/^\w{1,64}$/u.test(account.username) ||
    account.host != null ||
    account.isSuspended === true
  )
    throw new MisskeyFailure(401);
  const username = `${account.username}@${new URL(instanceUrl).hostname}`;
  return {
    instanceUrl,
    platformAccountId: `${instanceUrl}#${account.id}`,
    username,
    displayName: string(account.name)?.slice(0, 200) || username,
    profilePicture: httpsLink(account.avatarUrl),
    followers: account.followersCount,
    following: account.followingCount,
    posts: account.notesCount,
  };
}

export function noteAudience(
  note: JsonRecord,
): { visibility: "public" | "home" | "followers"; localOnly: boolean } | null {
  if (note.visibility !== "public" && note.visibility !== "home" && note.visibility !== "followers") return null;
  if (typeof note.localOnly !== "boolean") return null;
  return { visibility: note.visibility, localOnly: note.localOnly };
}

export function restrictAudience(options: MisskeyOptions, target: JsonRecord) {
  const audience = noteAudience(target);
  if (!audience) throw new MisskeyFailure(400);
  const visibility =
    ["followers", "home"].find((value) => value === options.visibility || value === audience.visibility) ?? "public";
  return { visibility, localOnly: Boolean(options.localOnly || audience.localOnly) };
}

export function createdNote(response: JsonRecord, references: { replyId?: string; renoteId?: string }) {
  const note = record(response.createdNote);
  if (
    !misskeyId(note.id) ||
    (references.replyId && note.replyId !== references.replyId) ||
    (references.renoteId && note.renoteId !== references.renoteId)
  )
    throw new MisskeyFailure();
  return { ...note, id: note.id };
}

export function reactionTotal(note: JsonRecord) {
  if (typeof note.reactionCount === "number") return note.reactionCount;
  if (!isRecord(note.reactions)) return;
  const counts = Object.values(note.reactions);
  if (!counts.every((count): count is number => typeof count === "number" && Number.isFinite(count))) return;
  return counts.reduce((total, count) => total + count, 0);
}
