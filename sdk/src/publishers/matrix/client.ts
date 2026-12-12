import { randomUUID } from "node:crypto";

import axios from "axios";

import { record, string, isRecord, type JsonRecord } from "../../social/shared";
import { publicInstanceLookup, publicInstanceOrigin } from "../../utils/public-instance";

import type { MatrixOptionsWithCredentials } from "../../types/post";
import type { ReadStream } from "node:fs";

export type MatrixCredentials = MatrixOptionsWithCredentials["credentials"];
const messages: Record<number, string> = {
  400: "Check the public Matrix homeserver URL, room ID and message.",
  401: "Reconnect the Matrix account.",
  403: "Choose a public, unencrypted room joined by the connected account. Check its posting permissions.",
  404: "The Matrix room or event is no longer available.",
  413: "The file exceeds the homeserver upload limit.",
  429: "Matrix rate limit reached. Try again later.",
};
export class MatrixError extends Error {
  readonly response: { status: number };
  constructor(status: number) {
    super(messages[status] ?? "Matrix did not confirm delivery. Check the room before retrying.");
    this.response = { status };
  }
}
export function eventId(id: unknown): id is string {
  return typeof id === "string" && /^\$[^\s/?#]{1,254}$/u.test(id);
}
function origin(url: string) {
  try {
    return publicInstanceOrigin(url, "Matrix");
  } catch {
    throw new MatrixError(400);
  }
}
export function roomPath(c: MatrixCredentials) {
  if (!/^![^\s/?#]{1,254}$/u.test(c.roomId)) throw new MatrixError(400);
  return `/client/v3/rooms/${encodeURIComponent(c.roomId)}`;
}
export async function matrixRequest(
  c: MatrixCredentials,
  path: string,
  opts: {
    signal?: AbortSignal;
    json?: JsonRecord;
    file?: ReadStream;
    size?: number;
    mime?: string;
    checkEncryption?: boolean;
    optionalState?: boolean;
  } = {},
): Promise<JsonRecord> {
  const url = origin(c.instanceUrl) + "/_matrix" + path;
  if (!c.accessToken || /\s/u.test(c.accessToken)) throw new MatrixError(401);
  const timeout = opts.file ? 120_000 : 12_000;
  const deadline = AbortSignal.timeout(timeout);
  const uploadMethod = opts.file ? "POST" : "GET";
  const response = await axios
    .request<unknown>({
      url,
      method: opts.json ? "PUT" : uploadMethod,
      data: opts.file ?? opts.json,
      headers: {
        Authorization: `Bearer ${c.accessToken}`,
        Accept: "application/json",
        ...(opts.file ? { "Content-Type": opts.mime, "Content-Length": opts.size } : {}),
      },
      proxy: false,
      maxRedirects: 0,
      lookup: publicInstanceLookup,
      timeout,
      signal: opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline,
      maxContentLength: 16 * 1024 * 1024,
      validateStatus: () => true,
    })
    .catch(() => {
      throw new MatrixError(0);
    });
  const body = record(response.data);
  // Only a missing state event is a valid negative answer. Timeouts, proxy 404s and empty responses are unsafe.
  if (opts.checkEncryption) {
    if (response.status === 404 && body.errcode === "M_NOT_FOUND") return {};
    throw new MatrixError(response.status === 429 ? 429 : 403);
  }
  if (opts.optionalState && response.status === 404 && body.errcode === "M_NOT_FOUND") return {};
  if (response.status < 200 || response.status >= 300) throw new MatrixError(response.status);
  if (!isRecord(response.data)) throw new MatrixError(0);
  return body;
}
export async function roomReady(c: MatrixCredentials, signal?: AbortSignal) {
  const path = roomPath(c);
  const who = await matrixRequest(c, "/client/v3/account/whoami", { signal });
  const id = string(who.user_id);
  if (!id || !/^@[^:\s]+:\S+$/u.test(id) || (c.userId && id !== c.userId)) throw new MatrixError(401);
  const [member, rules] = await Promise.all([
    matrixRequest(c, `${path}/state/m.room.member/${encodeURIComponent(id)}`, { signal }),
    matrixRequest(c, path + "/state/m.room.join_rules", { signal }),
    matrixRequest(c, path + "/state/m.room.encryption", { checkEncryption: true, signal }),
  ]);
  if (member.membership !== "join" || rules.join_rule !== "public") throw new MatrixError(403);
  return id;
}
function power(value: unknown): number {
  // Legacy rooms may encode integer levels as strings.
  const level = typeof value === "string" && /^-?\d+$/u.test(value) ? Number(value) : value;
  if (typeof level !== "number" || !Number.isSafeInteger(level)) throw new MatrixError(403);
  return level;
}

export async function roomPermissions(c: MatrixCredentials, userId: string) {
  const state = roomPath(c) + "/state/";
  const levels = await matrixRequest(c, state + "m.room.power_levels", { optionalState: true });
  const user = power(record(levels.users)[userId] ?? levels.users_default ?? 0);
  const events = record(levels.events);
  const threshold = (type: string) => power(events[type] ?? levels.events_default ?? 0);
  const canReply = user >= threshold("m.room.message");
  const canLike = user >= threshold("m.reaction");
  // Room version 12 introduced domainless IDs and exempted creators from power levels.
  if ((!canReply || !canLike) && !c.roomId.includes(":")) {
    const event = await matrixRequest(c, state + "m.room.create?format=event");
    const content = record(event.content);
    const others = content.additional_creators;
    if (
      Number(content.room_version) >= 12 &&
      (event.sender === userId || (Array.isArray(others) && others.includes(userId)))
    )
      return { canReply: true, canLike: true };
  }
  return { canReply, canLike };
}

export async function requireRoomAction(c: MatrixCredentials, action: "canReply" | "canLike") {
  const id = await roomReady(c);
  const permissions = await roomPermissions(c, id);
  if (!permissions[action]) throw new MatrixError(403);
}

export async function verifyMatrixConnection(c: MatrixCredentials) {
  const userId = await roomReady(c);
  const instanceUrl = origin(c.instanceUrl);
  return {
    id: `${instanceUrl}#${c.roomId}/${userId}`,
    username: userId,
    displayName: `${c.roomId} · ${userId}`,
    metadata: { instanceUrl, roomId: c.roomId, userId },
  };
}
export function eventLink(c: MatrixCredentials, id: string) {
  return `https://matrix.to/#/${encodeURIComponent(c.roomId)}/${encodeURIComponent(id)}`;
}
export async function sendEvent(c: MatrixCredentials, type: "m.room.message" | "m.reaction", content: JsonRecord) {
  const result = await matrixRequest(c, `${roomPath(c)}/send/${type}/${randomUUID()}`, { json: content });
  if (!eventId(result.event_id)) throw new MatrixError(0);
  return result.event_id;
}
export async function getMessage(c: MatrixCredentials, id: string, signal?: AbortSignal) {
  if (!eventId(id)) throw new MatrixError(400);
  const msg = await matrixRequest(c, `${roomPath(c)}/event/${encodeURIComponent(id)}`, { signal });
  if (
    msg.event_id !== id ||
    msg.room_id !== c.roomId ||
    msg.type !== "m.room.message" ||
    !string(record(msg.content).msgtype) ||
    record(msg.unsigned).redacted_because
  )
    throw new MatrixError(404);
  return msg;
}
export async function ownedMessage(c: MatrixCredentials, id: string, signal?: AbortSignal) {
  const owner = await roomReady(c, signal);
  const message = await getMessage(c, id, signal);
  if (message.sender !== owner) throw new MatrixError(403);
  return message;
}
