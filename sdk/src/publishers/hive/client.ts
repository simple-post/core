import { randomUUID } from "node:crypto";

import { cryptoUtils, PrivateKey, type Transaction } from "@hiveio/dhive";
import axios from "axios";

import { HIVE_MAX_BYTES, hiveBytes, hiveKeyMaterial, type hiveArticle } from "./validation";

import { isRecord, record, string, type JsonRecord } from "../../social/shared";
import { publicInstanceLookup } from "../../utils/public-instance";

import type { HiveOptionsWithCredentials } from "../../types/post";

export type HiveCredentials = HiveOptionsWithCredentials["credentials"];
const MAINNET = "beeab0de00000000000000000000000000000000000000000000000000000000";
const BROADCAST = "condenser_api.broadcast_transaction_synchronous";
const messages: Record<number, string> = {
  400: "Invalid Hive post, reply or destination.",
  401: "Use a dedicated Hive posting key with sufficient authority. Owner, active, memo and master credentials are not accepted.",
  404: "The Hive account, post or comment was not found.",
  429: "Hive rate limit reached. Allow five minutes between posts and three seconds between replies.",
  503: "Could not verify Hive mainnet or read the requested data.",
};
export class HiveError extends Error {
  readonly response: { status: number };
  constructor(status: number) {
    super(messages[status] ?? "Hive did not confirm delivery. Check the blog before retrying.");
    this.response = { status };
  }
}
type Method =
  | typeof BROADCAST
  | "condenser_api.get_config"
  | "condenser_api.get_accounts"
  | "condenser_api.get_dynamic_global_properties"
  | "bridge.get_profile"
  | "bridge.get_post"
  | "bridge.get_discussion";

// No generic transport or signing API is exported. Only public identifiers
// and locally signed comment operations ever leave the process.
async function rpc(method: Method, params: unknown, signal?: AbortSignal): Promise<unknown> {
  const write = method === BROADCAST;
  const timeout = write ? 35_000 : 15_000;
  const deadline = AbortSignal.timeout(timeout);
  const response = await axios
    .request<unknown>({
      url: "https://api.hive.blog",
      method: "POST",
      data: { jsonrpc: "2.0", id: 1, method, params },
      proxy: false,
      maxRedirects: 0,
      lookup: publicInstanceLookup,
      timeout,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      maxBodyLength: 512 * 1024,
      maxContentLength: 16 * 1024 * 1024,
      validateStatus: () => true,
    })
    .catch(() => {
      signal?.throwIfAborted();
      throw new HiveError(write ? 0 : 503);
    });
  if (response.status === 429) throw new HiveError(429);
  const body = record(response.data);
  if ((method === "bridge.get_discussion" || method === "bridge.get_post") && record(body.error).code === -32_602)
    throw new HiveError(404);
  if (
    response.status !== 200 ||
    body.id !== 1 ||
    body.jsonrpc !== "2.0" ||
    body.error ||
    !Object.hasOwn(body, "result")
  )
    throw new HiveError(write ? 0 : 503);
  return body.result;
}
function validUsername(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 3 &&
    value.length <= 16 &&
    value.split(".").every((label) => /^[a-z][a-z0-9-]+[a-z0-9]$/u.test(label))
  );
}
export function hiveRef(id: string) {
  const [author, permlink, ...rest] = id.split("/");
  if (!validUsername(author) || !permlink || rest.length > 0 || !/^[a-zA-Z0-9_-]{1,255}$/u.test(permlink))
    throw new HiveError(400);
  return { author, permlink };
}
export function hiveUrl(postId: string, category?: unknown, commentId?: string) {
  const prefix = typeof category === "string" && /^[a-z0-9-]{1,255}$/u.test(category) ? category + "/" : "";
  return "https://hive.blog/" + prefix + "@" + postId + (commentId ? "#@" + commentId : "");
}
export function hiveDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ?$/u.test(value)) return;
  const time = Date.parse(value.endsWith("Z") ? value : value + "Z");
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}
function decodeKey(value: string) {
  try {
    if (!/^5[1-9A-HJ-NP-Za-km-z]{50}$/u.test(value)) throw new HiveError(401);
    const key = PrivateKey.fromString(value);
    if (key.toString() !== value) throw new HiveError(401);
    return key;
  } catch {
    throw new HiveError(401);
  }
}
function weight(auth: unknown, publicKey: string) {
  const keys = record(auth).key_auths;
  if (
    !Array.isArray(keys) ||
    keys.some(
      (k) => !Array.isArray(k) || k.length !== 2 || typeof k[0] !== "string" || !Number.isSafeInteger(k[1]) || k[1] < 0,
    )
  )
    throw new HiveError(401);
  return keys.find((k) => k[0] === publicKey)?.[1] as number | undefined;
}
export async function verifyHiveConnection(credentials: HiveCredentials, signal?: AbortSignal) {
  const { username, postingKey } = credentials;
  if (!validUsername(username)) throw new HiveError(401);
  let publicKey: string;
  try {
    publicKey = decodeKey(postingKey).createPublic("STM").toString();
  } catch {
    throw new HiveError(401);
  }
  const config = record(await rpc("condenser_api.get_config", [], signal));
  if (config.HIVE_CHAIN_ID !== MAINNET) throw new HiveError(503);
  const accounts = await rpc("condenser_api.get_accounts", [[username]], signal);
  const user = record(Array.isArray(accounts) && accounts.length === 1 ? accounts[0] : undefined);
  const threshold = record(user.posting).weight_threshold;
  if (
    user.name !== username ||
    typeof threshold !== "number" ||
    !Number.isSafeInteger(threshold) ||
    threshold < 1 ||
    (weight(user.posting, publicKey) ?? 0) < threshold ||
    weight(user.active, publicKey) !== undefined ||
    weight(user.owner, publicKey) !== undefined ||
    !string(user.memo_key) ||
    user.memo_key === publicKey
  )
    throw new HiveError(401);
  return {
    id: username,
    username,
    displayName: "@" + username,
    lastPost: hiveDate(user.last_post),
    lastRootPost: hiveDate(user.last_root_post),
  };
}
export async function hiveProfile(username: string, signal?: AbortSignal) {
  const profile = record(await rpc("bridge.get_profile", { account: username }, signal));
  if (profile.name !== username) throw new HiveError(404);
  return profile;
}
export async function hivePost(username: string, postId: string, signal?: AbortSignal) {
  const ref = hiveRef(postId);
  if (ref.author !== username) throw new HiveError(404);
  const post = record(await rpc("bridge.get_post", ref, signal));
  if (post.author !== username || post.permlink !== ref.permlink || post.depth !== 0) throw new HiveError(404);
  return post;
}
export async function hiveDiscussion(username: string, postId: string) {
  const ref = hiveRef(postId);
  if (ref.author !== username) throw new HiveError(404);
  const rows = record(await rpc("bridge.get_discussion", ref));
  const root = record(rows[postId]);
  if (root.author !== username || root.permlink !== ref.permlink || root.depth !== 0) throw new HiveError(404);
  const linked = new Map<string, JsonRecord>([[postId, root]]);
  // The bridge returns a flattened tree. Accept a descendant only if the
  // entire path reaches this exact root without gaps, cycles or ID changes.
  for (const [id, value] of Object.entries(rows).sort(
    (a, b) => Number(record(a[1]).depth) - Number(record(b[1]).depth),
  )) {
    if (
      !isRecord(value) ||
      typeof value.depth !== "number" ||
      !Number.isInteger(value.depth) ||
      value.depth < 1 ||
      !validUsername(value.author) ||
      typeof value.permlink !== "string" ||
      !/^[a-zA-Z0-9_-]{1,255}$/u.test(value.permlink) ||
      id !== value.author + "/" + value.permlink ||
      typeof value.parent_author !== "string" ||
      typeof value.parent_permlink !== "string"
    )
      continue;
    const parent = linked.get(value.parent_author + "/" + value.parent_permlink);
    if (parent?.depth === value.depth - 1) linked.set(id, value);
  }
  linked.delete(postId);
  return linked;
}

type Publication = ReturnType<typeof hiveArticle> | { body: string; parent: string };
export async function publishHiveComment(credentials: HiveCredentials, post: Publication) {
  const reply = "parent" in post;
  const parent = reply ? hiveRef(post.parent) : undefined;
  const title = reply ? "" : post.title;
  const metadata = reply ? JSON.stringify({ app: "simplepost/1.0", format: "markdown" }) : post.metadata;
  if (
    !post.body.trim() ||
    hiveKeyMaterial(post.body) ||
    hiveKeyMaterial(title) ||
    hiveKeyMaterial(metadata) ||
    hiveBytes(title) + hiveBytes(post.body) + hiveBytes(metadata) > HIVE_MAX_BYTES ||
    post.body.includes("\0") ||
    hiveBytes(title) > 255
  )
    throw new HiveError(400);
  const account = await verifyHiveConnection(credentials);
  const head = record(await rpc("condenser_api.get_dynamic_global_properties", []));
  const block = head.head_block_number;
  const hash = string(head.head_block_id);
  const now = Date.parse(hiveDate(head.time) ?? "");
  if (
    typeof block !== "number" ||
    !Number.isSafeInteger(block) ||
    block <= 0 ||
    !hash ||
    !/^[a-f0-9]{40}$/u.test(hash) ||
    Buffer.from(hash, "hex").readUInt32BE(0) !== block ||
    !Number.isFinite(now) ||
    Math.abs(Date.now() - now) > 60_000
  )
    throw new HiveError(503);
  const last = reply ? account.lastPost : account.lastRootPost;
  if (last && now - Date.parse(last) < (reply ? 3000 : 300_000)) throw new HiveError(429);
  // A new server-generated permlink prevents callers from replacing an existing post.
  const permlink = "sp-" + randomUUID();
  const tx: Transaction = {
    ref_block_num: block % 65_536,
    ref_block_prefix: Buffer.from(hash, "hex").readUInt32LE(4),
    expiration: new Date(now + 60_000).toISOString().slice(0, 19),
    operations: [
      [
        "comment",
        {
          parent_author: parent?.author ?? "",
          parent_permlink: reply ? parent!.permlink : post.tags[0],
          author: account.username,
          permlink,
          title,
          body: post.body,
          json_metadata: metadata,
        },
      ],
    ],
    extensions: [],
  };
  let signed;
  let id;
  try {
    id = cryptoUtils.generateTrxId(tx);
    signed = cryptoUtils.signTransaction(tx, decodeKey(credentials.postingKey), Buffer.from(MAINNET, "hex"));
  } catch {
    throw new HiveError(400);
  }
  const result = record(await rpc(BROADCAST, [signed]));
  if (
    result.id !== id ||
    result.expired !== false ||
    typeof result.block_num !== "number" ||
    !Number.isSafeInteger(result.block_num) ||
    result.block_num <= 0
  )
    throw new HiveError(0);
  const reference = account.username + "/" + permlink;
  return { id: reference, url: hiveUrl(reference, reply ? undefined : post.tags[0]) };
}
