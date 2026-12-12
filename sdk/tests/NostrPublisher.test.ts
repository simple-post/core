import { createHash } from "node:crypto";
import dns from "node:dns";
import { EventEmitter } from "node:events";

import { schnorr } from "@noble/curves/secp256k1";
import { bech32 } from "@scure/base";
import WebSocket from "ws";

import {
  buildReplyOverlay,
  likeSocialItem,
  listSocialPostComments,
  NostrPublisher,
  post,
  PostErrorType,
  replyToSocialComment,
  verifyNostrConnection,
} from "../src";
import { loadNotes } from "../src/publishers/nostr/client";
import {
  hex,
  publicKey,
  signSocialEvent,
  verifiedEvent,
  type Event as NostrEvent,
} from "../src/publishers/nostr/protocol";
import { relayLookup, relayUrls } from "../src/publishers/nostr/relay";
import { rememberPermanentLink } from "../src/utils/permanent-media-link";

import type { SocialActivityAccount } from "../src";

jest.mock("ws", () => jest.fn());
const secret = schnorr.utils.randomSecretKey();
const accessToken = bech32.encode("nsec", bech32.toWords(secret));
const relays = ["wss://relay.example/"];
const credentials = { accessToken, relays };
const options = { nostr: { credentials } };
const pubkey = hex(schnorr.getPublicKey(secret));
const other = schnorr.utils.randomSecretKey();
const account: SocialActivityAccount = {
  accountId: "a",
  platform: "nostr",
  platformAccountId: pubkey,
  accessToken,
  credentials: { publicKey: pubkey, relays },
};
function fixture(kind: number, content: string, tags: string[][] = [], key = other, offset = 0): NostrEvent {
  const created_at = Math.floor(Date.now() / 1000) - 30 + offset;
  const author = hex(schnorr.getPublicKey(key));
  const id = createHash("sha256")
    .update(JSON.stringify([0, author, created_at, kind, tags, content]))
    .digest("hex");
  return { id, sig: hex(schnorr.sign(id, key)), pubkey: author, tags, kind, content, created_at };
}
const root = fixture(1, "First", [], secret);
const reply = fixture(1, "Reply", [["e", root.id, "", "root"]]);
const nested = fixture(
  1,
  "Nested",
  [
    ["e", root.id, "", "root"],
    ["e", reply.id, "", "reply"],
  ],
  other,
  1,
);
const target = { nativeId: reply.id, nativePostId: root.id, canReply: true, canLike: true, body: reply.content };
let history: NostrEvent[] = [];
let writes: NostrEvent[] = [];
let frames: string[] = [];
let ack: "accept" | "reject" | "mismatch" | "disconnect" = "accept";
let flood = false;

beforeEach(() => {
  history = [root, reply, nested];
  writes = [];
  frames = [];
  ack = "accept";
  flood = false;
  jest
    .mocked(WebSocket)
    .mockReset()
    .mockImplementation(((url: string) => {
      // eslint-disable-next-line unicorn/prefer-event-target -- Match ws event semantics in the mock.
      const socket = new EventEmitter();
      let done = false;
      const receive = (frame: unknown) => {
        if (!done) socket.emit("message", Buffer.from(JSON.stringify(frame)), false);
      };
      const send = (raw: string) => {
        frames.push(raw);
        const [command, idOrNote] = JSON.parse(raw);
        if (command === "REQ") {
          if (url.includes("offline")) {
            socket.emit("close");
            return;
          }
          receive(["AUTH", "do not sign this"]);
          receive(["EVENT", "incorrect-subscription", fixture(1, "Other")]);
          if (flood) {
            for (let i = 0; i < 121; i++) receive(["NOTICE", "flood"]);
            return;
          }
          // Send every event regardless of filter to test local verification.
          for (const event of history) receive(["EVENT", idOrNote, event]);
          receive(["EOSE", idOrNote]);
        } else if (command === "EVENT") {
          writes.push(idOrNote);
          if (ack !== "disconnect")
            receive([
              "OK",
              ack === "mismatch" ? root.id : idOrNote.id,
              ack !== "reject" && !url.includes("declined"),
              "",
            ]);
          if (!done) socket.emit("close");
        }
      };
      Object.assign(socket, {
        send,
        terminate: () => {
          done = true;
        },
      });
      queueMicrotask(() => socket.emit("open"));
      return socket;
    }) as unknown as (...args: ConstructorParameters<typeof WebSocket>) => WebSocket);
});
afterEach(() => jest.restoreAllMocks());

it.each([
  "http://relay.example",
  "ws://relay.example",
  "wss://127.0.0.1",
  "wss://0x7f000001",
  "wss://[::1]",
  "wss://secret@relay.example",
  "wss://x.local",
  "wss://x.internal",
  "wss://relay.example:444",
  "wss://relay.example?q=1",
  "wss://relay.example/#key",
])("rejects unsafe relay %s", (url) => {
  expect(() => relayUrls([url])).toThrow();
  expect(WebSocket).not.toHaveBeenCalled();
});
it("bounds relay count and refuses mixed public/private DNS answers at socket connection time", () => {
  expect(() => relayUrls([...relays, ...relays, ...relays, ...relays])).toThrow();
  jest.spyOn(dns, "lookup").mockImplementation(((
    _host: string,
    _opts: unknown,
    callback: (err: null, results: Array<{ address: string; family: number }>) => void,
  ) => {
    callback(null, [
      { address: "8.8.8.8", family: 4 },
      { address: "::ffff:10.1.1.2", family: 6 },
    ]);
  }) as typeof dns.lookup);
  const callback = jest.fn();
  relayLookup("relay.example", { all: true }, callback);
  expect(callback).toHaveBeenCalledWith(expect.any(Error), "", 4);
});
it("validates dedicated key format and rejects a different signing identity before opening sockets", async () => {
  for (const bad of ["00".repeat(32), "a b c", "npub" + accessToken.slice(4), accessToken.slice(0, -1) + "!"]) {
    expect(() => publicKey(bad)).toThrow("dedicated");
  }
  await expect(verifyNostrConnection({ ...credentials, publicKey: "f".repeat(64) })).rejects.toThrow();
  expect(WebSocket).not.toHaveBeenCalled();
});
it("connects read-only with a DNS-pinned TLS agent, suppresses AUTH and never discloses the signing key", async () => {
  const profile = await verifyNostrConnection(credentials);
  expect(profile.id).toBe(pubkey);
  expect(profile.username).toMatch(/^npub1/u);
  expect(frames).toHaveLength(1);
  expect(JSON.stringify({ profile, frames, publisher: new NostrPublisher(options) })).not.toContain(accessToken);
  expect(frames[0]).not.toContain(hex(secret));
  expect(WebSocket).toHaveBeenCalledWith(
    relays[0],
    expect.objectContaining({
      agent: expect.objectContaining({ options: expect.objectContaining({ lookup: relayLookup }) }),
      followRedirects: false,
      rejectUnauthorized: true,
      perMessageDeflate: false,
      maxPayload: 131_072,
    }),
  );
});
it("signs canonical NIP-01 bytes once for every relay and records partial success", async () => {
  const publisher = new NostrPublisher({
    nostr: { credentials: { accessToken, relays: [...relays, "wss://declined.example"] } },
  });
  const result = await publisher.post({ text: "Hi \n🌿" });
  expect(result).toMatchObject({
    error: PostErrorType.NO_ERROR,
    extraData: {
      platformData: { acceptedRelays: 1, configuredRelays: 2, nostrUri: expect.stringMatching(/^nostr:note1/u) },
    },
  });
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  const note = writes[0];
  const digest = createHash("sha256")
    .update(JSON.stringify([0, pubkey, note.created_at, 1, [], "Hi \n🌿"]))
    .digest("hex");
  expect(note.id).toBe(digest);
  expect(schnorr.verify(note.sig, digest, pubkey)).toBe(true);
  expect(result.id).toBe(digest);
  expect(JSON.stringify(frames)).not.toContain(accessToken);
});
it.each(["disconnect", "mismatch", "reject"] as const)(
  "requires an exact positive relay ACK and never resends on %s",
  async (mode) => {
    ack = mode;
    const result = await new NostrPublisher(options).post({ text: "Hello" });
    expect(result.error).toBe(mode === "reject" ? PostErrorType.PUBLISH_REJECTED : PostErrorType.API_ERROR);
    expect(writes).toHaveLength(1);
  },
);
it("rejects sensitive material, foreign visibility and temporary attachment links", async () => {
  for (const text of [accessToken, "nostr+walletconnect://x", hex(secret)]) {
    expect(() => signSocialEvent(accessToken, 1, text, [])).toThrow();
  }
  const nostr = { credentials, published: false };
  const result = await post({ content: { text: "Restricted" }, platforms: ["nostr"], options: { nostr } });
  expect(result.get("nostr")?.error).toBe(PostErrorType.INVALID_CONTENT);
  expect(
    NostrPublisher.validate({ media: [{ type: "image", url: "https://cdn.example/image?X-Amz-Signature=sensitive" }] })
      .isValid,
  ).toBe(false);
  expect(writes).toHaveLength(0);
});
it("chains verified own notes and rejects a foreign parent", async () => {
  const overlay = buildReplyOverlay("nostr", { parentPostId: root.id });
  if (overlay?.platform !== "nostr") throw new Error("Missing Nostr overlay");
  const publisher = new NostrPublisher(options);
  const result = await publisher.post({ text: "More" }, { nostr: { credentials, ...overlay.options } });
  expect(result.error).toBe(PostErrorType.NO_ERROR);
  expect(writes[0].tags).toContainEqual(["e", root.id, "", "root", pubkey]);
  const rejected = await publisher.post({ text: "More" }, { nostr: { credentials, replyToId: reply.id } });
  expect(rejected.error).toBe(PostErrorType.PREPARATION_ERROR);
  expect(writes).toHaveLength(1);
});
it("checks canonical bytes, signature and filters on incoming events", () => {
  const filter = { kinds: [1], "#e": [root.id], limit: 1 };
  expect(verifiedEvent(reply, filter)).toEqual(reply);
  expect(verifiedEvent({ ...reply, content: "tampered" }, filter)).toBeUndefined();
  expect(verifiedEvent({ ...reply, sig: "f".repeat(128) }, filter)).toBeUndefined();
  expect(verifiedEvent(root, filter)).toBeUndefined();
  expect(verifiedEvent(reply, { ...filter, authors: [pubkey] })).toBeUndefined();
});
it("merges signed event IDs, skips mentions, paginates replies and rejects hostile cursors", async () => {
  history.push(reply, { ...reply, id: "b".repeat(64) }, fixture(1, "Mention", [["e", root.id, "", "mention"]]));
  const first = await listSocialPostComments(account, { nativePostId: root.id }, { limit: 1 });
  if (!first.ok) throw new Error("Missing first page.");
  expect(first.data.data).toMatchObject([{ nativeId: nested.id, parentNativeId: reply.id }]);
  const next = await listSocialPostComments(account, { nativePostId: root.id }, { cursor: first.data.nextCursor });
  expect(next).toMatchObject({ ok: true, data: { data: [{ nativeId: reply.id, parentNativeId: root.id }] } });
  await expect(
    listSocialPostComments(account, { nativePostId: root.id }, { cursor: "wss://elsewhere.example" }),
  ).resolves.toMatchObject({ ok: false });
});
it("signs NIP-10 replies and NIP-25 likes only for verified descendants", async () => {
  await expect(replyToSocialComment({ account, target, text: "Thanks!" })).resolves.toMatchObject({ ok: true });
  expect(writes[0].tags).toContainEqual(["e", reply.id, "", "reply", reply.pubkey]);
  expect(writes[0].tags).toContainEqual(["e", root.id, "", "root", root.pubkey]);
  await expect(likeSocialItem({ account, target })).resolves.toMatchObject({ ok: true });
  expect(writes[1]).toMatchObject({
    kind: 7,
    content: "+",
    tags: [
      ["e", reply.id],
      ["p", reply.pubkey],
      ["k", "1"],
    ],
  });
  history.push(writes[1]);
  await expect(likeSocialItem({ account, target })).resolves.toMatchObject({ ok: true });
  const unrelated = fixture(1, "Stranger", []);
  history.push(unrelated);
  await expect(
    replyToSocialComment({ account, target: { ...target, nativeId: unrelated.id }, text: "No" }),
  ).resolves.toMatchObject({ ok: false });
  expect(writes).toHaveLength(2);
});
it("deduplicates positive reactions, counts replies and reports only observed account metrics", async () => {
  history.push(
    fixture(1, "Misdirected reply", [
      ["e", reply.id, "", "root"],
      ["e", root.id, "", "reply"],
    ]),
    fixture(7, "+", [["e", root.id]]),
    fixture(7, "👍", [["e", root.id]]),
    fixture(6, "", [["e", root.id]]),
    fixture(
      3,
      "",
      [
        ["p", reply.pubkey],
        ["p", reply.pubkey],
      ],
      secret,
    ),
  );
  const publisher = new NostrPublisher(options);
  const { results } = await publisher.getPostAnalytics([{ postId: root.id }]);
  expect(results[0].metrics).toEqual({ likes: 1, comments: 2, shares: 1 });
  await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({ metrics: { following: 1, posts: 1 } });
});
it("bounds unrelated relay traffic", async () => {
  flood = true;
  await expect(verifyNostrConnection(credentials)).rejects.toThrow();
  expect(writes).toHaveLength(0);
});
it("publishes only the original durable URL in NIP-92 tags and note text", async () => {
  const media = { type: "image" as const, url: "https://temp.example/photo?sig=temporary", caption: "Landscape" };
  const permanent = "https://cdn.example/photo.jpg";
  rememberPermanentLink(media, permanent);
  class MediaPublisher extends NostrPublisher {
    send() {
      return this.postContent({ media: [{ ...media }] });
    }
  }
  expect(NostrPublisher.mediaRequirement).toBe("either");
  await new MediaPublisher(options).send();
  expect(writes[0].content).toBe(permanent);
  expect(writes[0].tags).toEqual([["imeta", "url " + permanent, "alt Landscape"]]);
  expect(JSON.stringify(frames)).not.toContain("temporary");
  // eslint-disable-next-line unicorn/no-useless-undefined -- The helper requires an explicit original URL or undefined.
  rememberPermanentLink(media, undefined);
  expect(NostrPublisher.validate({ media: [media] }).isValid).toBe(false);
});

it("retries missing note reads during outages without hiding a verified copy", async () => {
  const partial = [...relays, "wss://offline.example/"];
  await expect(loadNotes(partial, [root.id])).resolves.toEqual([root]);
  history = [];
  await expect(loadNotes(partial, [root.id])).rejects.toMatchObject({ outcome: "unavailable" });
  await expect(loadNotes(relays, [root.id])).rejects.toMatchObject({ outcome: "missing" });
});
