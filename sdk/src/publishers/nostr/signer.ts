import { randomUUID } from "node:crypto";

import { schnorr } from "@noble/curves/secp256k1";
import { nip44 } from "nostr-tools";

import { digest, hex, isId, publicKey, signSocialEvent, verifiedEvent, type Event } from "./protocol";
import { openRelay, relayUrls, RelayFailure } from "./relay";
import { hasSecret } from "./validation";

import { isRecord } from "../../social/shared";

type Client = { signer: string; clientSecret: string; relays: string[] };
const prefix = "nip46:";
const rpcKind = 24_133;

function session(token: string): Client & { user: string } {
  try {
    if (!token.startsWith(prefix) || token.length > 4096) throw new RelayFailure();
    const raw: unknown = JSON.parse(Buffer.from(token.slice(prefix.length), "base64url").toString("utf8"));
    if (!isRecord(raw) || !isId(raw.signer) || !isId(raw.clientSecret) || !isId(raw.user)) throw new RelayFailure();
    return { signer: raw.signer, clientSecret: raw.clientSecret, user: raw.user, relays: relayUrls(raw.relays) };
  } catch {
    throw new RelayFailure();
  }
}

export function signerPublicKey(token: string) {
  return token.startsWith(prefix) ? session(token).user : publicKey(token);
}

// Subscribe before sending the request. Ignore unrelated or replayed replies.
// A signer can refuse a request. Never open signer-provided auth URLs or pass
// provider error payloads back to logs or callers.
function roundTrip(url: string, request: Event, signer: string, id: string, key: Uint8Array, signal: AbortSignal) {
  return new Promise<string | null>((resolve, reject) => {
    const { socket, agent } = openRelay(url);
    const sub = randomUUID().replaceAll("-", "");
    const filter = {
      authors: [signer],
      kinds: [rpcKind],
      "#p": [request.pubkey],
      since: request.created_at - 60,
      limit: 32,
    };
    let done = false;
    let frames = 0;
    let bytes = 0;
    const fail = () => finish();
    const timer = setTimeout(fail, 40_000);
    function finish(answer?: string | null) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      socket.terminate();
      agent.destroy();
      if (answer === undefined) reject(new RelayFailure());
      else resolve(answer);
    }
    signal.addEventListener("abort", fail, { once: true });
    socket.on("error", fail);
    socket.on("close", fail);
    socket.on("open", () => {
      if (done) return;
      const check = (error?: Error | null) => {
        if (error) fail();
      };
      socket.send(JSON.stringify(["REQ", sub, filter]), check);
      socket.send(JSON.stringify(["EVENT", request]), check);
    });
    socket.on("message", (payload, binary) => {
      if (done) return;
      if (binary || !Buffer.isBuffer(payload) || ++frames > 64 || (bytes += payload.length) > 1024 * 1024)
        return fail();
      try {
        const msg: unknown = JSON.parse(payload.toString("utf8"));
        if (!Array.isArray(msg)) return fail();
        if (msg[0] === "OK" && msg[1] === request.id && msg[2] === false) return fail();
        if (msg[1] !== sub) return;
        if (msg[0] === "CLOSED") return fail();
        if (msg[0] !== "EVENT") return;
        const event = verifiedEvent(msg[2], filter);
        if (
          !event ||
          event.created_at < filter.since ||
          !event.tags.some(([k, v]) => k === "p" && v === request.pubkey)
        )
          return;
        const data: unknown = JSON.parse(nip44.v2.decrypt(event.content, key));
        if (!isRecord(data) || data.id !== id || data.result === "auth_url") return;
        finish(!data.error && typeof data.result === "string" ? data.result : null);
      } catch {
        // A bad frame cannot satisfy the pending request.
      }
    });
  });
}

async function rpc(client: Client, method: "connect" | "get_public_key" | "sign_event", params: string[]) {
  const secret = Buffer.from(client.clientSecret, "hex");
  const stop = new AbortController();
  let key: Uint8Array | undefined;
  try {
    const id = randomUUID();
    const conversation = nip44.v2.utils.getConversationKey(secret, client.signer);
    key = conversation;
    const event = {
      pubkey: hex(schnorr.getPublicKey(secret)),
      kind: rpcKind,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["p", client.signer]],
      content: nip44.v2.encrypt(JSON.stringify({ id, method, params }), conversation),
    };
    const hash = digest(event);
    const request = { ...event, id: hex(hash), sig: hex(schnorr.sign(hash, secret)) };
    const answer = await Promise.any(
      client.relays.map((url) => roundTrip(url, request, client.signer, id, conversation, stop.signal)),
    );
    if (answer === null) throw new RelayFailure();
    return answer;
  } catch {
    throw new RelayFailure();
  } finally {
    stop.abort();
    secret.fill(0);
    key?.fill(0);
  }
}

// The one-time pairing link is used once and never included in the session.
// Store the result as an account secret. The signer may represent a different
// public identity, so pin the signing account returned by get_public_key.
export async function connectNostrSigner(uri: string): Promise<string> {
  try {
    if (uri.length > 4096 || !/^bunker:\/\/[0-9a-f]{64}\/?\?[^#\s]+$/u.test(uri)) throw new RelayFailure();
    const url = new URL(uri);
    const relays = relayUrls(url.searchParams.getAll("relay"));
    const secret = url.searchParams.get("secret") ?? "";
    if (url.searchParams.getAll("secret").length > 1 || hasSecret(secret)) throw new RelayFailure();
    const bytes = schnorr.utils.randomSecretKey();
    const client = { signer: url.hostname, relays, clientSecret: hex(bytes) };
    bytes.fill(0);
    const ack = await rpc(client, "connect", [
      client.signer,
      secret,
      "sign_event:1,sign_event:7",
      JSON.stringify({ name: "SimplePost" }),
    ]);
    if (ack !== "ack" && (!secret || ack !== secret)) throw new RelayFailure();
    const user = await rpc(client, "get_public_key", []);
    if (!isId(user)) throw new RelayFailure();
    return prefix + Buffer.from(JSON.stringify({ ...client, user })).toString("base64url");
  } catch {
    throw new Error("Check the Nostr signer link, relays and approval.");
  }
}

export async function signNote(token: string, kind: 1 | 7, content: string, tags: string[][]): Promise<Event> {
  if (!token.startsWith(prefix)) return signSocialEvent(token, kind, content, tags);
  const client = session(token);
  const clear = JSON.stringify([content, tags]);
  if (
    (kind !== 1 && kind !== 7) ||
    (kind === 7 && content !== "+") ||
    hasSecret(clear) ||
    clear.toLowerCase().includes(client.clientSecret)
  )
    throw new RelayFailure();
  const draft = { kind, created_at: Math.floor(Date.now() / 1000), content, tags };
  const expected = hex(digest({ ...draft, pubkey: client.user }));
  try {
    const raw: unknown = JSON.parse(await rpc(client, "sign_event", [JSON.stringify(draft)]));
    const event = verifiedEvent(raw, { kinds: [kind], authors: [client.user], ids: [expected], limit: 1 });
    if (event) return event;
  } catch {
    // Drop any rejected or malformed signer output.
  }
  throw new RelayFailure();
}
