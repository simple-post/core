import { Message, MessageType, ed25519 } from "@farcaster/core";
import axios from "axios";

import {
  FarcasterPublisher,
  likeSocialItem,
  listSocialPostComments,
  prepareFarcasterSigner,
  registerFarcasterSigner,
  replyToSocialComment,
  verifyFarcasterConnection,
} from "../src";
import { messages } from "../src/publishers/farcaster/client";
import { validateFarcasterContent } from "../src/publishers/farcaster/validation";
import { publishCast } from "../src/publishers/farcaster/write";
import { rememberPermanentLink } from "../src/utils/permanent-media-link";
import { publicInstanceLookup } from "../src/utils/public-instance";

jest.mock("axios");
const request = jest.mocked(axios.request);
const credentials = { fid: "42", instanceUrl: "https://node.example.org", accessToken: "ed25519:" + "07".repeat(32) };
const account = {
  accountId: "a",
  platform: "farcaster",
  platformAccountId: "42",
  credentials: { fid: "42", instanceUrl: credentials.instanceUrl },
  accessToken: credentials.accessToken,
};
// EIP-712 signatures over a fixed Ed25519 test public key, made with a disposable local account.
const fixture = {
  now: 1_780_000_000,
  key: "0xea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c",
  approval: {
    address: "0x6AE92876d571c5E57799a879dCDffECB13f29a94",
    requestSignature:
      "0x1e24454cc46997607ebfc4e33227faf627dee7772bfcfc5458d79cd883568738560b375cfdcac8be62367f6c223f5d9c7d378b23062ced443395813fdc9bac1f1b",
    custodySignature:
      "0x112cc3d3980e5c8d8db4457c1e6898fe9b1bdb88f41f00a4277cb17f872560df11fe821ffa2ed747ba04f63250877c1422b91781b57d64e3a5f4b28513b7f7071c",
    nonce: 13,
    deadline: 170_541_400,
  },
};
const { key, approval } = fixture;
const signed = {
  source: "SIGNER_SOURCE_OFFCHAIN",
  fid: 42,
  key,
  keyType: 1,
  scopes: ["MESSAGE_TYPE_CAST_ADD", "MESSAGE_TYPE_REACTION_ADD"],
};
const storage = { limits: [{ storeType: "Casts", limit: 5000, used: 6 }] };
const root = "0x" + "01".repeat(20),
  child = "0x" + "02".repeat(20);
const ref = { fid: 42, hash: root };
const network = "FARCASTER_NETWORK_MAINNET";
const cast = {
  hash: root,
  data: { type: "MESSAGE_TYPE_CAST_ADD", network, fid: 42, timestamp: 12_345, castAddBody: { text: "Hello" } },
};
const reply = {
  hash: child,
  data: {
    ...cast.data,
    fid: 43,
    castAddBody: { parentCastId: ref, text: "😄 hi", mentions: [42], mentionsPositions: [4] },
  },
};
const publisher = new FarcasterPublisher({ farcaster: { credentials } });
const respond = (data: unknown, status = 200) => request.mockResolvedValueOnce({ data, status });
const token = (...parts: unknown[]) => Buffer.from(JSON.stringify(parts)).toString("base64");
function lastQuery() {
  const params = request.mock.calls.at(-1)?.[0].params;
  if (!(params instanceof URLSearchParams)) throw new Error("Missing query");
  return params;
}
function ready() {
  respond({ signer: signed });
  respond(storage);
}
function registry() {
  respond({
    fid: 42,
    chainId: 10,
    type: "EVENT_TYPE_ID_REGISTER",
    idRegisterEventBody: { to: approval.address.toLowerCase() },
  });
  respond({ currentUserNonce: 12, gaslessSignerCount: 0, gaslessSignerLimit: 1000 });
  respond(storage);
}
function acknowledge() {
  request.mockImplementationOnce(async ({ data }) => {
    if (!Buffer.isBuffer(data)) throw new Error("Missing protobuf");
    const message = Message.decode(data);
    return {
      status: 200,
      data: {
        data: { fid: 42, type: "MESSAGE_TYPE_" + MessageType[message.data?.type ?? 0], network },
        hash: "0x" + Buffer.from(message.hash).toString("hex"),
        signer: key,
      },
    };
  });
}
function sent() {
  const req = request.mock.calls.at(-1)?.[0];
  expect(req).toMatchObject({
    method: "POST",
    url: "https://node.example.org/v1/submitMessage",
    headers: { "Content-Type": "application/octet-stream" },
    lookup: publicInstanceLookup,
    maxRedirects: 0,
    proxy: false,
  });
  if (!Buffer.isBuffer(req?.data)) throw new Error("Missing bytes");
  return Message.decode(req.data);
}
beforeEach(() => request.mockReset());
afterEach(() => jest.restoreAllMocks());

it("binds two real typed signatures to only casts and reactions, the active FID, key, deadline and nonce", async () => {
  jest.spyOn(Date, "now").mockReturnValue(fixture.now * 1000);
  registry();
  const challenge = await prepareFarcasterSigner(credentials, approval.address, key);
  expect(challenge).toMatchObject({
    nonce: 13,
    deadline: approval.deadline,
    authorization: { message: { fid: "42", scopes: [1, 3], key, ttl: 2_592_000 } },
    keyRequest: { message: { requestFid: "42", key } },
  });
  registry();
  acknowledge();
  await expect(registerFarcasterSigner(credentials, approval)).resolves.toMatch(/^0x[\da-f]{40}$/u);
  const m = sent();
  expect(m.data?.keyAddBody).toMatchObject({ scopes: [1, 3], nonce: 13, ttl: 2_592_000 });
  const valid = await ed25519.verifyMessageHashSignature(m.signature, m.hash, m.signer);
  expect(valid._unsafeUnwrap()).toBe(true);
  expect(JSON.stringify(request.mock.calls)).not.toContain(credentials.accessToken);
  registry();
  await expect(
    registerFarcasterSigner(credentials, { ...approval, custodySignature: approval.requestSignature }),
  ).rejects.toThrow();
  registry();
  await expect(registerFarcasterSigner(credentials, { ...approval, nonce: 11 })).rejects.toThrow();
  await expect(registerFarcasterSigner(credentials, { ...approval, deadline: 1 })).rejects.toThrow();
  expect(request.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1);
});

it.each([
  "http://hub.example.org",
  "https://127.0.0.1",
  "https://snap.local",
  "https://secret@hub.example.org",
  "https://hub.example.org/x",
])("rejects unsafe node %s without sending credentials", async (instanceUrl) => {
  await expect(verifyFarcasterConnection({ ...credentials, instanceUrl })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it("refuses wallet-shaped secrets and verifies the registered FID before storing a signer", async () => {
  await expect(verifyFarcasterConnection({ ...credentials, accessToken: "0x" + "01".repeat(32) })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  ready();
  respond({
    messages: [
      {
        data: {
          type: "MESSAGE_TYPE_USER_DATA_ADD",
          fid: 42,
          network,
          userDataBody: { type: "USER_DATA_TYPE_USERNAME", value: "alex" },
        },
      },
    ],
  });
  const result = await verifyFarcasterConnection(credentials);
  expect(result).toMatchObject({ id: "42", username: "alex", canLike: true, metadata: account.credentials });
  expect(JSON.stringify(result)).not.toContain(credentials.accessToken);
  expect(JSON.stringify(request.mock.calls)).not.toContain(credentials.accessToken);
});
it.each([{ fid: 9 }, { key: "0x" + "01".repeat(32) }, { expiresAt: 1 }, { scopes: ["MESSAGE_TYPE_LINK_ADD"] }])(
  "blocks misbound, expired or unscoped signers (%#)",
  async (override) => {
    respond({ signer: { ...signed, ...override } });
    expect(await publisher.validateReadiness()).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(1);
  },
);
it("enforces UTF-8 rather than UTF-16 limits and rejects expiring media URLs", () => {
  expect(validateFarcasterContent({ text: "🐈".repeat(2500) }).isValid).toBe(true);
  expect(validateFarcasterContent({ text: "🐈".repeat(2501) }).isValid).toBe(false);
  for (const url of [
    "https://example.org/a?X-Amz-Signature=s",
    "https://example.org/" + "x".repeat(256),
    "http://insecure.example/a",
  ])
    expect(validateFarcasterContent({ media: [{ type: "image", url }] }).isValid).toBe(false);
  expect(validateFarcasterContent({ media: [{ type: "image", url: "https://example.org/a.jpg" }] }).isValid).toBe(true);
});
it.each([
  ["hello", 0],
  ["🐈".repeat(100), 1],
  ["a".repeat(1025), 2],
] as const)("sends a signed native cast (%#)", async (text, type) => {
  ready();
  ready();
  acknowledge();
  const result = await publisher.post({ text });
  expect(result.id).toMatch(/^0x[\da-f]{40}$/u);
  const msg = sent();
  expect(msg.data).toMatchObject({ network: 1, fid: 42, castAddBody: { type, text } });
  const valid = await ed25519.verifyMessageHashSignature(msg.signature, msg.hash, msg.signer);
  expect(valid._unsafeUnwrap()).toBe(true);
});
it("omits untrusted pagination totals, verifies identities and counts distinct reactions", async () => {
  const react = (type: string) => ({
    data: { network, fid: 49, type: "MESSAGE_TYPE_REACTION_ADD", reactionBody: { type, targetCastId: ref } },
  });
  const like = react("REACTION_TYPE_LIKE");
  respond(cast);
  respond({ messages: [reply] });
  respond({ messages: [like, like, react("REACTION_TYPE_RECAST")] });
  const result = await publisher.getPostAnalytics([{ postId: root }]);
  expect(result.results[0].metrics).toEqual({ likes: 1, shares: 1, comments: 1 });
  respond({ messages: [cast] });
  respond({
    messages: [
      { data: { network, type: "MESSAGE_TYPE_LINK_ADD", fid: 43, linkBody: { type: "follow", targetFid: 42 } } },
    ],
  });
  respond({ messages: [] });
  expect(await publisher.getAccountAnalytics()).toMatchObject({ metrics: { posts: 1, followers: 1, following: 0 } });
  respond(cast);
  respond({ messages: [], nextPageToken: "https://evil.example/" });
  respond({ messages: [] });
  const invalid = await publisher.getPostAnalytics([{ postId: root }]);
  expect(invalid.results[0].status).not.toBe("ok");
});
it("finishes post and account scans on Snapchain's all-null shard cursors", async () => {
  const end = token(null, null);
  respond(cast);
  respond({ messages: [reply], nextPageToken: end });
  respond({ messages: [], nextPageToken: "" });
  const result = await publisher.getPostAnalytics([{ postId: root }]);
  expect(result.results[0].metrics).toEqual({ likes: 0, shares: 0, comments: 1 });
  respond({ messages: [cast] });
  respond({ messages: [], nextPageToken: end });
  respond({ messages: [] });
  expect(await publisher.getAccountAnalytics()).toMatchObject({ metrics: { posts: 1, followers: 0, following: 0 } });
  expect(request).toHaveBeenCalledTimes(6);
});
it("keeps all Inbox replies when a combined page exceeds the per-shard limit", async () => {
  const second = { ...reply, hash: "0x" + "03".repeat(20) };
  respond(cast);
  respond({ signer: signed });
  respond({ messages: [reply, second], nextPageToken: token([1], [2]) });
  const result = await listSocialPostComments(account, { nativePostId: root }, { limit: 1 });
  if (!result.ok) throw new Error(result.error.message);
  expect(result.data.data.map((item) => item.nativeId)).toEqual([child, second.hash]);
  expect(result.data.nextCursor).toBe(token([1], [2]));
  expect(lastQuery().get("pageSize")).toBe("1");
});
it.each(["castsByParent", "reactionsByCast", "linksByTargetFid"])(
  "never reopens exhausted shards on %s when a node restarts them",
  async (method) => {
    const cursor = token(null, [1]);
    respond({ messages: [cast, reply], nextPageToken: token([2], [3]) });
    const page = await messages(credentials, method, {}, 1, cursor);
    expect(page.next).toBe(token(null, [3]));
    respond({ messages: [cast], nextPageToken: token([2], null) });
    const last = await messages(credentials, method, {}, 1, page.next);
    expect(last.next).toBeUndefined();
    expect(lastQuery().get("pageToken")).toBe(page.next);
    await expect(messages(credentials, method, {}, 1, token(null, null))).resolves.toEqual({ items: [] });
    expect(request).toHaveBeenCalledTimes(2);
  },
);
it("passes legacy opaque tokens through and accepts combined pages without a token", async () => {
  respond({ messages: [reply, cast], nextPageToken: "older-page" });
  const page = await messages(credentials, "castsByParent", {}, 1);
  expect(page.next).toBe("older-page");
  respond({ messages: [reply, cast], nextPageToken: "" });
  const last = await messages(credentials, "castsByParent", {}, 1, page.next);
  expect(last.items).toHaveLength(2);
  expect(last.next).toBeUndefined();
  expect(lastQuery().get("pageToken")).toBe(page.next);
  // Single-shard methods always use opaque tokens and a global limit.
  respond({ messages: [cast], nextPageToken: token(null) });
  const single = await messages(credentials, "castsByFid", {}, 1);
  expect(single.next).toBe(token(null));
  respond({ messages: [cast, reply] });
  await expect(messages(credentials, "castsByFid", {}, 1)).rejects.toThrow();
});
it("rejects unbounded fan-out, invalid shard bytes, changes in shard count and stalled cursors", async () => {
  const cursor = token(null, [42]);
  for (const nextPageToken of [token([256], null), token([1]), token([2], [42]), "x".repeat(2049)]) {
    respond({ messages: [], nextPageToken });
    await expect(messages(credentials, "castsByParent", {}, 1, cursor)).rejects.toMatchObject({
      response: { status: 502 },
    });
  }
  respond({ messages: Array.from({ length: 9 }).fill(reply) });
  await expect(messages(credentials, "castsByParent", {}, 1)).rejects.toThrow();
  for (const invalid of [token(...Array.from({ length: 9 }).fill(null)), token([-1]), "x".repeat(2049)])
    await expect(messages(credentials, "castsByParent", {}, 1, invalid)).rejects.toMatchObject({
      response: { status: 400 },
    });
  expect(request).toHaveBeenCalledTimes(5);
});
it("pages through direct replies, revalidates the parent and author before reacting or replying", async () => {
  respond(cast);
  respond({ signer: signed });
  respond({ messages: [reply], nextPageToken: "cursor" });
  const result = await listSocialPostComments(account, { nativePostId: root });
  if (!result.ok) throw new Error(result.error.message);
  expect(result.data.nextCursor).toBe("cursor");
  const target = result.data.data[0];
  expect(target).toMatchObject({ body: "😄@fid:42 hi", nativeId: child, author: { id: "43" }, canLike: true });
  respond(cast);
  respond(reply);
  ready();
  acknowledge();
  expect(await replyToSocialComment({ account, target, text: "Thanks!" })).toMatchObject({ ok: true });
  expect(sent().data?.castAddBody?.parentCastId?.fid).toBe(43);
  respond(cast);
  respond(reply);
  respond({ signer: signed });
  acknowledge();
  expect(await likeSocialItem({ account, target })).toMatchObject({ ok: true });
  expect(sent().data?.reactionBody?.targetCastId?.fid).toBe(43);
  respond(cast);
  respond({ ...reply, data: { ...reply.data, castAddBody: { text: "moved" } } });
  expect(await likeSocialItem({ account, target })).toMatchObject({ ok: false, error: { code: "not_found" } });
  respond(cast);
  respond(reply);
  ready();
  request.mockRejectedValueOnce(new Error(credentials.accessToken));
  const unknown = await replyToSocialComment({ account, target, text: "Thanks!" });
  expect(unknown).toMatchObject({ ok: false, error: { code: "uncertain" } });
  expect(JSON.stringify(unknown)).not.toContain(credentials.accessToken);
  expect(request.mock.calls.filter(([req]) => req.method === "POST")).toHaveLength(3);
});
it("keeps the original embed when another destination requires a temporary upload", async () => {
  const media = { type: "image" as const, url: "https://cdn.example.org/staging.jpg?sig=temporary" };
  rememberPermanentLink(media, "https://media.example.org/image.jpg");
  ready();
  acknowledge();
  await publishCast(credentials, { text: "Photo", media: [{ ...media }] });
  expect(sent().data?.castAddBody?.embeds).toMatchObject([{ url: "https://media.example.org/image.jpg" }]);
  rememberPermanentLink(media);
  await expect(publishCast(credentials, { text: "Photo", media: [media] })).rejects.toThrow();
});

it("never includes signing secrets in a serialized publisher", () => {
  expect(JSON.stringify(publisher)).not.toContain(credentials.accessToken);
});

it.each([{ source: "SIGNER_SOURCE_ONCHAIN" }, { scopes: ["MESSAGE_TYPE_CAST_ADD", "MESSAGE_TYPE_LINK_ADD"] }])(
  "refuses broad signers at the hosted connection boundary (%#)",
  async (override) => {
    respond({ signer: { ...signed, ...override } });
    await expect(verifyFarcasterConnection(credentials, { requireScoped: true })).rejects.toMatchObject({
      response: { status: 403 },
    });
    expect(request).toHaveBeenCalledTimes(1);
  },
);
