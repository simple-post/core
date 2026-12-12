import { schnorr, secp256k1 } from "@noble/curves/secp256k1";
import { sha256 } from "@noble/hashes/sha256";
import { bech32 } from "@scure/base";

import { isRecord } from "../../social/shared";

export interface Event {
  id: string;
  pubkey: string;
  sig: string;
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}
export interface Filter {
  kinds: number[];
  ids?: string[];
  authors?: string[];
  "#e"?: string[];
  limit: number;
}
export const isId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
export const hex = (data: Uint8Array) => Buffer.from(data).toString("hex");
export const npub = (pubkey: string) => bech32.encode("npub", bech32.toWords(Buffer.from(pubkey, "hex")));
export const noteUri = (id: string) => "nostr:" + bech32.encode("note", bech32.toWords(Buffer.from(id, "hex")));

function secret(nsec: string) {
  try {
    if (typeof nsec !== "string" || !/^nsec1[0-9a-z]{58}$/u.test(nsec)) throw new Error("Invalid signing key.");
    const decoded = bech32.decode(nsec as `nsec1${string}`);
    const bytes = Uint8Array.from(bech32.fromWords(decoded.words));
    if (decoded.prefix !== "nsec" || bytes.length !== 32 || !secp256k1.utils.isValidPrivateKey(bytes))
      throw new Error("Invalid signing key.");
    return bytes;
  } catch {
    // Decoder errors can repeat the entire secret. Never propagate their messages.
    throw new Error("Provide a valid, dedicated Nostr social signing key.");
  }
}

export function publicKey(nsec: string) {
  const key = secret(nsec);
  try {
    return hex(schnorr.getPublicKey(key));
  } finally {
    key.fill(0);
  }
}

type Unsigned = Omit<Event, "id" | "sig">;
export function digest(event: Unsigned) {
  return sha256(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]));
}

// Only these two explicitly constructed public event types can be signed.
// Never sign a relay challenge, remote payload, wallet request or user-supplied event.
export function signSocialEvent(nsec: string, kind: 1 | 7, content: string, tags: string[][]): Event {
  if (
    (kind !== 1 && kind !== 7) ||
    (kind === 7 && content !== "+") ||
    /nsec1[0-9a-z]{58}|bunker:|nip46:|nostr\+walletconnect:|nostrwalletconnect:/iu.test(JSON.stringify([content, tags]))
  )
    throw new Error("Unsafe Nostr event.");
  const key = secret(nsec);
  try {
    if (JSON.stringify([content, tags]).toLowerCase().includes(hex(key))) throw new Error("Unsafe Nostr event.");
    const event = {
      pubkey: hex(schnorr.getPublicKey(key)),
      kind,
      created_at: Math.floor(Date.now() / 1000),
      content,
      tags,
    };
    const hash = digest(event);
    return { ...event, id: hex(hash), sig: hex(schnorr.sign(hash, key)) };
  } finally {
    key.fill(0);
  }
}

// Check the requested filter locally. Relays are untrusted indexes and may
// send unrelated objects, forged events, duplicate IDs or arbitrary tags.
export function verifiedEvent(raw: unknown, filter: Filter): Event | undefined {
  if (!isRecord(raw)) return;
  const { id, pubkey, sig, kind, content, tags, created_at } = raw;
  if (
    !isId(id) ||
    !isId(pubkey) ||
    typeof sig !== "string" ||
    !/^[a-f0-9]{128}$/u.test(sig) ||
    typeof kind !== "number" ||
    !filter.kinds.includes(kind) ||
    typeof created_at !== "number" ||
    !Number.isSafeInteger(created_at) ||
    created_at < 0 ||
    created_at > Math.floor(Date.now() / 1000) + 300 ||
    typeof content !== "string" ||
    content.length > 65_536 ||
    !Array.isArray(tags) ||
    tags.length > 2048 ||
    !tags.every(
      (tag): tag is string[] =>
        Array.isArray(tag) &&
        tag.length <= 32 &&
        tag.every((value) => typeof value === "string" && value.length <= 4096),
    ) ||
    (filter.ids && !filter.ids.includes(id)) ||
    (filter.authors && !filter.authors.includes(pubkey)) ||
    (filter["#e"] && !tags.some(([key, value]) => key === "e" && filter["#e"]?.includes(value)))
  )
    return;
  const event = { id, pubkey, sig, kind, content, tags, created_at };
  try {
    const hash = digest(event);
    if (hex(hash) === id && schnorr.verify(sig, hash, pubkey)) return event;
  } catch {
    return;
  }
}

export function references(event: Event) {
  const refs = event.tags.filter((tag) => tag[0] === "e" && isId(tag[1]));
  const roots = refs.filter((tag) => tag[3] === "root");
  const replies = refs.filter((tag) => tag[3] === "reply");
  if (roots.length > 1 || replies.length > 1) return;
  // NIP-10 marked tags take precedence. Ignore mention-only references.
  const unmarked = refs.filter((tag) => !tag[3]);
  const root = roots[0]?.[1] ?? (replies.length > 0 ? replies[0][1] : unmarked[0]?.[1]);
  const parent = replies[0]?.[1] ?? (roots.length > 0 ? root : unmarked.at(-1)?.[1]);
  if (!root || !parent) return;
  return { root, parent };
}

export function replyTags(root: Event, parent: Event): string[][] {
  const tags = [["e", root.id, "", "root", root.pubkey]];
  if (root.id !== parent.id) tags.push(["e", parent.id, "", "reply", parent.pubkey]);
  // Notify only the participants being replied to. Never forward a stranger's tag list.
  for (const key of new Set([parent.pubkey, root.pubkey])) tags.push(["p", key]);
  return tags;
}
export function reactsTo(event: Event, id: string) {
  if (event.kind !== 7 || !["", "+", "👍", "❤", "❤️"].includes(event.content)) return false;
  // NIP-25 identifies the target with the final e tag.
  let target: string | undefined;
  for (const tag of event.tags) if (tag[0] === "e") target = tag[1];
  return target === id;
}
