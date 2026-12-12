import axios from "axios";

import { isRecord, record, safeCursor, string, type JsonRecord } from "../../social/shared";
import { publicInstanceLookup, publicInstanceOrigin } from "../../utils/public-instance";

import type { FarcasterOptionsWithCredentials } from "../../types/post";
import type { Message } from "@farcaster/core";

export type Credentials = FarcasterOptionsWithCredentials["credentials"];
export type Destination = Pick<Credentials, "instanceUrl" | "fid">;
export type CastRef = { fid: number; hash: string };
export const epoch = 1_609_459_200;
export const hashValid = (value: unknown): value is string =>
  typeof value === "string" && /^0x[\da-f]{40}$/iu.test(value);
export const fidValid = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const mainnet = "FARCASTER_NETWORK_MAINNET";
const diagnostic: Record<number, string> = {
  400: "Check the Farcaster ID, cast and Snapchain server.",
  401: "Reconnect Farcaster with an active Ed25519 signer.",
  403: "Check the Farcaster signer's permissions and account storage.",
  404: "Snapchain could not find this cast.",
  429: "The Snapchain node is rate limiting requests. Try again later.",
};
export class FarcasterError extends Error {
  readonly response: { status: number };
  constructor(
    status: number,
    readonly uncertain = false,
  ) {
    super(
      uncertain
        ? "Delivery is uncertain. Check Farcaster before retrying."
        : (diagnostic[status] ?? "The Snapchain node did not confirm the request."),
    );
    this.response = { status };
  }
}
export function destination(c: Destination) {
  if (typeof c.fid !== "string" || !/^[1-9]\d{0,14}$/u.test(c.fid)) throw new FarcasterError(400);
  try {
    return { instanceUrl: publicInstanceOrigin(c.instanceUrl, "Snapchain"), fid: c.fid };
  } catch {
    throw new FarcasterError(400);
  }
}

type Query = Record<string, string>;
export async function nodeRequest(
  c: Destination,
  method: string,
  query: Query = {},
  signal?: AbortSignal,
  bytes?: Uint8Array,
) {
  const { instanceUrl } = destination(c);
  const timeout = 12_000;
  const deadline = AbortSignal.timeout(timeout);
  try {
    const response = await axios.request<unknown>({
      url: instanceUrl + "/v1/" + method,
      method: bytes ? "POST" : "GET",
      params: new URLSearchParams(query),
      headers: { Accept: "application/json", ...(bytes && { "Content-Type": "application/octet-stream" }) },
      data: bytes ? Buffer.from(bytes) : undefined,
      proxy: false,
      maxRedirects: 0,
      lookup: publicInstanceLookup,
      timeout,
      maxBodyLength: 64 * 1024,
      maxContentLength: 8 * 1024 * 1024,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      validateStatus: () => true,
    });
    const status = response.status;
    if (status < 200 || status >= 300)
      throw new FarcasterError(status, !!bytes && ![400, 401, 403, 404, 413, 422, 429].includes(status));
    if (!isRecord(response.data)) throw new FarcasterError(502, !!bytes);
    return response.data;
  } catch (error) {
    if (error instanceof FarcasterError) throw error;
    signal?.throwIfAborted();
    throw new FarcasterError(503, !!bytes);
  }
}
export async function signerFor(c: Credentials) {
  if (typeof c.accessToken !== "string" || !/^ed25519:[\da-f]{64}$/iu.test(c.accessToken))
    throw new FarcasterError(401);
  const { NobleEd25519Signer } = await import("@farcaster/core");
  const signer = new NobleEd25519Signer(Buffer.from(c.accessToken.slice(8), "hex"));
  const key = await signer.getSignerKey();
  if (key.isErr()) throw new FarcasterError(401);
  return { signer, key: key.value, hex: "0x" + Buffer.from(key.value).toString("hex") };
}
export async function activeSigner(c: Credentials, signal?: AbortSignal, requireScoped = false) {
  const keys = await signerFor(c);
  const { fid } = destination(c);
  const response = await nodeRequest(c, "signer", { fid, signer: keys.hex }, signal);
  const info = record(response.signer);
  if (info.key !== keys.hex || info.keyType !== 1 || info.fid !== Number(fid)) throw new FarcasterError(401);
  if (!requireScoped && info.source === "SIGNER_SOURCE_ONCHAIN") return { ...keys, canLike: true };
  if (
    info.source !== "SIGNER_SOURCE_OFFCHAIN" ||
    !Array.isArray(info.scopes) ||
    !info.scopes.includes("MESSAGE_TYPE_CAST_ADD") ||
    (requireScoped &&
      info.scopes.some((scope) => scope !== "MESSAGE_TYPE_CAST_ADD" && scope !== "MESSAGE_TYPE_REACTION_ADD"))
  )
    throw new FarcasterError(403);
  if (info.expiresAt !== undefined && (!fidValid(info.expiresAt) || info.expiresAt <= Date.now() / 1000))
    throw new FarcasterError(401);
  return { ...keys, canLike: info.scopes.includes("MESSAGE_TYPE_REACTION_ADD") };
}
export async function castStorage(c: Destination, signal?: AbortSignal) {
  const storage = await nodeRequest(c, "storageLimitsByFid", { fid: c.fid }, signal);
  const casts = Array.isArray(storage.limits)
    ? storage.limits.map((row) => record(row)).find((row) => row.storeType === "Casts" || row.name === "CASTS")
    : undefined;
  if (!casts || !fidValid(casts.limit)) throw new FarcasterError(403);
}
export async function verifyFarcasterConnection(c: Credentials, options?: { requireScoped?: boolean }) {
  const dest = destination(c);
  const signer = await activeSigner(c, undefined, options?.requireScoped);
  await castStorage(c);
  const profile = await nodeRequest(c, "userDataByFid", { fid: c.fid });
  const fields = Array.isArray(profile.messages)
    ? profile.messages
        .map((row) => record(record(row).data))
        .filter((d) => d.network === mainnet && d.fid === Number(c.fid) && d.type === "MESSAGE_TYPE_USER_DATA_ADD")
        .map((d) => record(d.userDataBody))
    : [];
  const username = string(fields.find((f) => f.type === "USER_DATA_TYPE_USERNAME")?.value);
  const displayName = string(fields.find((f) => f.type === "USER_DATA_TYPE_DISPLAY")?.value)
    ?.replaceAll(/\p{Cc}/gu, " ")
    .slice(0, 100);
  const handle = username && /^[\da-z.-]{1,63}$/iu.test(username) ? username : "fid-" + c.fid;
  return { id: c.fid, username: handle, displayName: displayName || handle, metadata: dest, canLike: signer.canLike };
}

export const link = (hash: string) => "https://farcaster.xyz/~/conversations/" + hash;
export const sameCast = (value: unknown, ref: CastRef) =>
  record(value).fid === ref.fid && record(value).hash === ref.hash;
export function parseCast(row: JsonRecord) {
  const data = record(row.data);
  const body = record(data.castAddBody);
  if (
    !hashValid(row.hash) ||
    data.network !== mainnet ||
    data.type !== "MESSAGE_TYPE_CAST_ADD" ||
    !fidValid(data.fid) ||
    !fidValid(data.timestamp) ||
    data.timestamp > 4_294_967_295 ||
    typeof body.text !== "string"
  )
    throw new FarcasterError(502);
  return {
    fid: data.fid,
    hash: row.hash,
    body,
    text: body.text,
    createdAt: new Date((data.timestamp + epoch) * 1000).toISOString(),
  };
}
export async function getCast(c: Destination, ref: CastRef, signal?: AbortSignal) {
  if (!hashValid(ref.hash) || !fidValid(ref.fid)) throw new FarcasterError(400);
  const msg = parseCast(await nodeRequest(c, "castById", { fid: String(ref.fid), hash: ref.hash }, signal));
  if (!sameCast(msg, ref)) throw new FarcasterError(404);
  return msg;
}

// Snapchain applies pageSize independently to each shard on these routes.
// Bound fan-out even on a final page where there is no token to give the count.
const shardedMethods = new Set(["castsByParent", "reactionsByCast", "linksByTargetFid"]);
const maxShards = 8;
type ShardToken = (number[] | null)[];

function shardToken(cursor: string | undefined, status: 400 | 502): ShardToken | undefined {
  // Only inspect bounded, standard base64-encoded JSON arrays. Older nodes
  // return opaque cursors that must round-trip unmodified.
  if (!cursor || !safeCursor(cursor)) return;
  const bytes = Buffer.from(cursor, "base64");
  const json = bytes.toString("utf8");
  if (!json.startsWith("[") || bytes.toString("base64") !== cursor) return;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return;
  }
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > maxShards ||
    !value.every(
      (part) =>
        part === null ||
        (Array.isArray(part) && part.length > 0 && part.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)),
    )
  )
    throw new FarcasterError(status);
  return value;
}

export async function messages(
  c: Destination,
  method: string,
  query: Query,
  limit: number,
  cursor?: string,
  signal?: AbortSignal,
) {
  if (cursor !== undefined && !safeCursor(cursor)) throw new FarcasterError(400);
  const sharded = shardedMethods.has(method);
  const previous = sharded ? shardToken(cursor, 400) : undefined;
  if (previous?.every((part) => part === null)) return { items: [], next: undefined };
  const result = await nodeRequest(
    c,
    method,
    { ...query, pageSize: String(limit), reverse: "true", ...(cursor && { pageToken: cursor }) },
    signal,
  );
  let next = safeCursor(string(result.nextPageToken));
  if (result.nextPageToken && !next) throw new FarcasterError(502);
  const current = sharded ? shardToken(next, 502) : undefined;
  const shards = current?.length ?? previous?.length ?? (sharded ? maxShards : 1);
  if (!Array.isArray(result.messages) || result.messages.length > limit * shards) throw new FarcasterError(502);
  if (current) {
    if (previous && previous.length !== current.length) throw new FarcasterError(502);
    // A null position is exhausted. Snapchain reads it from the start on
    // subsequent requests, so never re-open it when other shards advance.
    const remaining = current.map((part, i) => (previous?.[i] === null ? null : part));
    next = remaining.every((part) => part === null)
      ? undefined
      : Buffer.from(JSON.stringify(remaining)).toString("base64");
  }
  if (next && (next === cursor || !safeCursor(next))) throw new FarcasterError(502);
  return { items: result.messages.map((row) => record(row)), next };
}

export async function submit(c: Destination, message: Message) {
  const { Message: codec, MessageType } = await import("@farcaster/core");
  const result = await nodeRequest(c, "submitMessage", {}, undefined, codec.encode(message).finish());
  const hash = "0x" + Buffer.from(message.hash).toString("hex");
  const data = record(result.data);
  if (
    result.hash !== hash ||
    result.signer !== "0x" + Buffer.from(message.signer).toString("hex") ||
    data.fid !== Number(c.fid) ||
    data.network !== mainnet ||
    !message.data ||
    data.type !== "MESSAGE_TYPE_" + MessageType[message.data.type]
  )
    throw new FarcasterError(502, true);
  return hash;
}
