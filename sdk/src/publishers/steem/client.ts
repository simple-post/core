import { randomUUID } from "node:crypto";

import { cryptoUtils, PrivateKey, type Transaction } from "@hiveio/dhive";
import axios from "axios";

import { containsSteemSecret } from "./validation";

import { isRecord, record } from "../../social/shared";

import type { SteemOptions } from "../../types/post";

export type SteemCredentials = NonNullable<SteemOptions["credentials"]>;
const RPC = "https://api.steemit.com/";
// Steem mainnet has a zero chain ID. Never use the signing library's default.
const CHAIN_ID = Buffer.alloc(32);
const PREFIX = "STM";
const messages = {
  authentication: "Use a dedicated private Steem posting key authorized for this account.",
  network: "The Steem node did not confirm the requested data.",
  not_found: "The requested Steem post could not be verified.",
  invalid_request: "Check the Steem account, target and public content.",
  rate_limited: "Steem limits publishing frequency. Try again later.",
  uncertain: "Steem may have accepted the post. Check the account before trying again.",
  permission_required: "This Steem discussion does not allow replies.",
  rejected:
    "Steem rejected the publication. Check your posting authority, available resource credits and posting interval.",
};

export class SteemError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
    this.name = "SteemError";
  }
}

type ReadMethod =
  | "condenser_api.get_config"
  | "condenser_api.get_accounts"
  | "condenser_api.get_dynamic_global_properties"
  | "condenser_api.get_content"
  | "condenser_api.get_follow_count"
  | "bridge.get_discussion";
const BROADCAST = "condenser_api.broadcast_transaction_synchronous";

async function rpc(method: ReadMethod | typeof BROADCAST, params: unknown, signal?: AbortSignal): Promise<unknown> {
  const write = method === BROADCAST;
  const timeout = write ? 35_000 : 10_000;
  const deadline = AbortSignal.timeout(timeout);
  try {
    const response = await axios.post<unknown>(
      RPC,
      { jsonrpc: "2.0", method, params, id: 1 },
      {
        timeout,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        headers: { "User-Agent": "SimplePost/1.0", "Content-Type": "application/json" },
        maxRedirects: 0,
        proxy: false,
        maxContentLength: 8 * 1024 * 1024,
        maxBodyLength: 512 * 1024,
        validateStatus: () => true,
      },
    );
    const data = record(response.data);
    if (!write && response.status === 429) throw new SteemError("rate_limited");
    if (response.status === 200 && data.jsonrpc === "2.0" && data.id === 1) {
      if (!data.error && data.result !== undefined) return data.result;
      // Only a definitive chain validation error is safe to treat as a rejection.
      if (write && record(data.error).code === 10 && record(record(data.error).data).name === "assert_exception")
        throw new SteemError("rejected");
    }
  } catch (error) {
    if (error instanceof SteemError) throw error;
    signal?.throwIfAborted();
    // Never propagate provider messages, request bodies or signing exceptions.
  }
  throw new SteemError(write ? "uncertain" : "network");
}

export function validSteemName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 16 &&
    value.split(".").every((part) => /^[a-z][a-z0-9-]+[a-z0-9]$/u.test(part))
  );
}

export function validPermlink(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,254}$/u.test(value);
}

export function parseSteemId(id: string, owner?: string) {
  const [author, permlink, ...rest] = id.split("/");
  if (
    rest.length > 0 ||
    !validSteemName(author) ||
    !validPermlink(permlink) ||
    (owner !== undefined && author !== owner)
  )
    throw new SteemError("invalid_request");
  return { author, permlink };
}

function privatePostingKey(value: unknown): PrivateKey {
  if (typeof value === "string" && /^5[HJK][1-9A-HJ-NP-Za-km-z]{49}$/u.test(value)) {
    try {
      const key = PrivateKey.fromString(value);
      if (key.toString() === value) return key;
    } catch {
      /* Do not expose decoder errors. */
    }
  }
  throw new SteemError("authentication");
}

export function steemCredentials(value: unknown): SteemCredentials {
  const { username, postingKey } = record(value);
  if (!validSteemName(username) || typeof postingKey !== "string") throw new SteemError("authentication");
  privatePostingKey(postingKey);
  return { username, postingKey };
}

const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

function keyWeight(authority: unknown, publicKey: string) {
  const { key_auths: keys, weight_threshold: threshold } = record(authority);
  if (
    !positive(threshold) ||
    !Array.isArray(keys) ||
    keys.some((entry) => !Array.isArray(entry) || typeof entry[0] !== "string" || !positive(entry[1]))
  )
    throw new SteemError("authentication");
  const entry = keys.find(([key]) => key === publicKey);
  return { listed: Boolean(entry), sufficient: Boolean(entry && entry[1] >= threshold) };
}

export async function readSteemAccount(credentials: SteemCredentials, signal?: AbortSignal) {
  const { username, postingKey } = steemCredentials(credentials);
  let publicKey: string;
  try {
    publicKey = privatePostingKey(postingKey).createPublic(PREFIX).toString();
  } catch {
    throw new SteemError("authentication");
  }
  const chain = record(await rpc("condenser_api.get_config", [], signal));
  if (chain.STEEM_CHAIN_ID !== CHAIN_ID.toString("hex") || chain.STEEM_ADDRESS_PREFIX !== PREFIX)
    throw new SteemError("network");
  const accounts = await rpc("condenser_api.get_accounts", [[username]], signal);
  if (!Array.isArray(accounts) || accounts.length !== 1) throw new SteemError("authentication");
  const account = record(accounts[0]);
  if (
    account.name !== username ||
    typeof account.memo_key !== "string" ||
    !account.memo_key.startsWith(PREFIX) ||
    account.memo_key === publicKey ||
    keyWeight(account.owner, publicKey).listed ||
    keyWeight(account.active, publicKey).listed ||
    !keyWeight(account.posting, publicKey).sufficient
  )
    throw new SteemError("authentication");
  return account;
}

export async function verifySteemAccount(credentials: SteemCredentials) {
  const auth = steemCredentials(credentials);
  await readSteemAccount(auth);
  return { username: auth.username, platformAccountId: auth.username };
}

export async function steemContent(id: string, owner?: string, signal?: AbortSignal) {
  const { author, permlink } = parseSteemId(id, owner);
  const post = record(await rpc("condenser_api.get_content", [author, permlink], signal));
  if (post.author !== author || post.permlink !== permlink || (owner !== undefined && post.parent_author !== ""))
    throw new SteemError("not_found");
  return post;
}

export async function steemFollows(username: string, signal?: AbortSignal) {
  const counts = record(await rpc("condenser_api.get_follow_count", [username], signal));
  if (counts.account !== username) throw new SteemError("network");
  return counts;
}

export async function steemDiscussion(id: string, username: string) {
  const result = await rpc("bridge.get_discussion", parseSteemId(id, username));
  if (!isRecord(result)) throw new SteemError("network");
  return Object.values(result).filter((value) => isRecord(value));
}

export function steemTime(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ?$/u.test(value)) return;
  const ms = Date.parse(value.endsWith("Z") ? value : value + "Z");
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

type Post = { title: string; body: string; category: string; metadata: string };
type Reply = { parentId: string; body: string };

// Sign a single comment operation assembled locally. There is deliberately no
// generic transaction, key export, arbitrary operation or RPC option.
export async function sendSteemComment(auth: SteemCredentials, content: Post | Reply) {
  if (containsSteemSecret(JSON.stringify(content))) throw new SteemError("invalid_request");
  const parent = "parentId" in content ? parseSteemId(content.parentId) : { author: "", permlink: content.category };
  const head = record(await rpc("condenser_api.get_dynamic_global_properties", []));
  const { head_block_number: height, head_block_id: block } = head;
  const time = Date.parse(steemTime(head.time) ?? "");
  if (
    !positive(height) ||
    typeof block !== "string" ||
    !/^[a-f0-9]{40}$/u.test(block) ||
    Number.parseInt(block.slice(0, 8), 16) !== height ||
    !Number.isFinite(time) ||
    Math.abs(Date.now() - time) > 60_000
  )
    throw new SteemError("network");
  const permlink = "sp-" + randomUUID();
  const transaction: Transaction = {
    ref_block_num: height % 65_536,
    ref_block_prefix: Buffer.from(block, "hex").readUInt32LE(4),
    expiration: new Date(time + 120_000).toISOString().slice(0, 19),
    operations: [
      [
        "comment",
        {
          author: auth.username,
          permlink,
          parent_author: parent.author,
          parent_permlink: parent.permlink,
          title: "title" in content ? content.title : "",
          body: content.body,
          json_metadata:
            "metadata" in content ? content.metadata : JSON.stringify({ app: "simplepost/1.0", format: "markdown" }),
        },
      ],
    ],
    extensions: [],
  };
  let transactionId: string;
  let signed;
  try {
    transactionId = cryptoUtils.generateTrxId(transaction);
    signed = cryptoUtils.signTransaction(transaction, privatePostingKey(auth.postingKey), CHAIN_ID);
  } catch {
    throw new SteemError("authentication");
  }
  const result = record(await rpc(BROADCAST, [signed]));
  if (result.id !== transactionId || !positive(result.block_num) || result.expired !== false)
    throw new SteemError("uncertain");
  return { id: auth.username + "/" + permlink, createdAt: new Date().toISOString() };
}

export function steemLink(id: string) {
  return "https://steemit.com/@" + id;
}
