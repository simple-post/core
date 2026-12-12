import { cryptoUtils, PrivateKey, Signature, type SignedTransaction } from "@hiveio/dhive";
import axios from "axios";

import {
  SteemPublisher,
  PostErrorType,
  verifySteemAccount,
  listSocialPostComments,
  replyToSocialComment,
  getSocialActivityCapabilities,
} from "../src";
import { steemArticle } from "../src/publishers/steem/validation";
import { validateContentForPlatform } from "../src/validation";

import type { SteemOptions } from "../src";

jest.mock("axios");

const username = "alice";
const privateKey = PrivateKey.fromSeed("unit test only, never funded");
const postingKey = privateKey.toString();
const publicKey = privateKey.createPublic("STM").toString();
const otherKey = PrivateKey.fromSeed("other unit test key").createPublic("STM").toString();
const auth = { username, postingKey };
const account = { accountId: "a", platform: "steem", platformAccountId: username, username, accessToken: postingKey };
const authority = (key: string, threshold = 1) => ({
  weight_threshold: threshold,
  key_auths: [[key, 1]],
  account_auths: [],
});
const profile = {
  name: username,
  owner: authority(otherKey),
  active: authority(otherKey),
  posting: authority(publicKey),
  memo_key: otherKey,
  post_count: 4,
};
const chain = { STEEM_ADDRESS_PREFIX: "STM", STEEM_CHAIN_ID: "0".repeat(64) };
const nativePostId = "alice/example";
const post = { nativePostId };
const root = {
  author: username,
  permlink: "example",
  parent_author: "",
  created: "2026-01-01T10:00:00",
  allow_replies: true,
};
const comment = {
  author: "bob",
  permlink: "first",
  parent_author: username,
  parent_permlink: "example",
  body: "First",
  created: "2026-01-01T10:01:00",
};
const nested = {
  author: "carol",
  permlink: "next",
  parent_author: "bob",
  parent_permlink: "first",
  root_author: username,
  root_permlink: "example",
  body: "Next",
  created: "2026-01-01T10:02:00",
};
const target = { nativePostId, nativeId: "carol/next", canReply: true, body: "Next" };
const publisher = new SteemPublisher({ steem: { credentials: auth } });
const request = jest.mocked(axios.post);
const envelope = (result: unknown) => ({ status: 200, data: { result, id: 1, jsonrpc: "2.0" } });
const respond = (result: unknown) => request.mockResolvedValueOnce(envelope(result));
const verified = () => {
  respond(chain);
  respond([profile]);
};
const head = () => ({
  head_block_number: 65_539,
  head_block_id: "0001000301020304" + "0".repeat(24),
  time: new Date().toISOString().slice(0, 19),
});
const confirm = () =>
  request.mockImplementationOnce(async (_url, data) => {
    const [signed] = (data as { params: SignedTransaction[] }).params;
    return envelope({ id: cryptoUtils.generateTrxId(signed), block_num: 65_540, trx_num: 1, expired: false });
  });
function signedCall() {
  const data = request.mock.calls.at(-1)?.[1] as { method: string; params: SignedTransaction[] };
  expect(data.method).toBe("condenser_api.broadcast_transaction_synchronous");
  const [signed] = data.params;
  expect(signed.ref_block_num).toBe(3);
  expect(signed.ref_block_prefix).toBe(0x04_03_02_01);
  expect(signed.operations).toHaveLength(1);
  expect(signed.operations[0][0]).toBe("comment");
  expect(signed.signatures).toHaveLength(1);
  const digest = cryptoUtils.transactionDigest(signed, Buffer.alloc(32));
  const recovered = Signature.fromString(signed.signatures[0]).recover(digest, "STM").toString();
  expect(recovered).toBe(publicKey);
  return signed.operations[0][1] as { permlink: string; json_metadata: string };
}

beforeEach(() => request.mockReset());
afterEach(() => {
  for (const [url, data, options] of request.mock.calls) {
    expect(url).toBe("https://api.steemit.com/");
    expect(options).toMatchObject({ proxy: false, maxRedirects: 0 });
    expect(JSON.stringify({ data, options })).not.toContain(postingKey);
  }
});

it("checks the dedicated authority on Steem and returns only the account identity", async () => {
  verified();
  expect(await verifySteemAccount(auth)).toEqual({ username, platformAccountId: username });
  expect(request.mock.calls[1][1]).toMatchObject({ method: "condenser_api.get_accounts", params: [[username]] });
});

it.each([
  { name: "someone" },
  { owner: authority(publicKey, 2) },
  { active: authority(publicKey) },
  { memo_key: publicKey },
  { posting: authority(publicKey, 2) },
  { posting: authority(otherKey) },
  { active: undefined },
  { owner: { weight_threshold: 1, key_auths: [null] } },
])("rejects privileged or insufficient signing authority (%#)", async (patch) => {
  respond(chain);
  respond([{ ...profile, ...patch }]);
  await expect(verifySteemAccount(auth)).rejects.toMatchObject({ code: "authentication" });
  expect(request).toHaveBeenCalledTimes(2);
});

it("refuses master passwords and bad checksums before network access and rejects a different chain", async () => {
  for (const invalid of ["P" + postingKey, postingKey.slice(0, 49) + "11", "not-a-key"]) {
    await expect(verifySteemAccount({ username, postingKey: invalid })).rejects.toMatchObject({
      code: "authentication",
    });
  }
  expect(request).not.toHaveBeenCalled();
  respond({ ...chain, STEEM_CHAIN_ID: "a".repeat(64) });
  await expect(verifySteemAccount(auth)).rejects.toMatchObject({ code: "network" });
  expect(request).toHaveBeenCalledTimes(1);
});

it("signs a public post locally with one pinned comment operation and verifies the transaction ID", async () => {
  verified();
  respond(head());
  confirm();
  const result = await publisher.post(
    { text: "## News\nNew release" },
    { steem: { credentials: auth, tags: ["news", "videos"] } },
  );
  expect(result.error).toBe(PostErrorType.NO_ERROR);
  const operation = signedCall();
  expect(operation).toMatchObject({
    author: username,
    parent_author: "",
    parent_permlink: "news",
    title: "News",
    body: "## News\nNew release",
  });
  expect(JSON.parse(operation.json_metadata)).toMatchObject({ format: "markdown", tags: ["news", "videos"] });
  expect(result.id).toBe("alice/" + operation.permlink);
  expect(result.url).toBe("https://steemit.com/@" + result.id);
});

it("does not automatically repeat an ambiguous broadcast and never forwards error text", async () => {
  verified();
  respond(head());
  request.mockRejectedValueOnce(new Error("timeout " + postingKey));
  const result = await publisher.post({ text: "Test" });
  expect(result.error).toBe(PostErrorType.API_ERROR);
  expect(result.message).toMatch(/check the account/iu);
  expect(JSON.stringify(result)).not.toContain(postingKey);
  expect(request).toHaveBeenCalledTimes(4);
  verified();
  respond(head());
  respond({ id: "unrelated", block_num: 65_540, expired: false });
  expect(await publisher.post({ text: "Test" })).toMatchObject({ error: PostErrorType.API_ERROR });
  expect(request).toHaveBeenCalledTimes(8);
});

it("does not sign against a stale head block or within the root post cooldown", async () => {
  verified();
  respond({ ...head(), time: "1970-01-01T00:00:00" });
  expect(await publisher.post({ text: "Test" })).not.toMatchObject({ error: PostErrorType.NO_ERROR });
  respond(chain);
  respond([{ ...profile, last_root_post: new Date().toISOString().slice(0, 19) }]);
  expect(await publisher.post({ text: "Test" })).not.toMatchObject({ error: PostErrorType.NO_ERROR });
  expect(request).toHaveBeenCalledTimes(5);
});

it("validates permanent media, UTF-8 limits and unsupported visibility before signing", () => {
  for (const setting of [
    { privacyStatus: "private" },
    { published: false },
    { tags: ["News"] },
    { tags: ["hive-129948"] },
    { tags: ["a", "a"] },
    { tags: ["a", "b", "c", "d", "e", "f"] },
    { title: "字".repeat(86) },
  ])
    expect(validateContentForPlatform("steem", { text: "test" }, { steem: setting as SteemOptions }).isValid).toBe(
      false,
    );
  for (const text of ["", postingKey, "P" + postingKey, "🚀".repeat(16_000)])
    expect(SteemPublisher.validate({ text }).isValid).toBe(false);
  for (const url of [
    "https://cdn.example/a.png?token=private",
    "https://storage.example/temp_upload.png",
    "http://cdn.example/a.png",
    "https://127.0.0.1/a.png",
    "https://password@cdn.example/b.jpg",
  ])
    expect(SteemPublisher.validate({ media: [{ type: "image", url }] }).isValid).toBe(false);
  const article = steemArticle({
    media: [
      { type: "image", url: "https://cdn.example/a.png" },
      { type: "video", url: "https://cdn.example/a.mp4" },
    ],
  });
  expect(article.category).toBe("blog");
  expect(article.body).toContain("![Image](<https://cdn.example/a.png>)");
  expect(article.body).toContain("[Video](<https://cdn.example/a.mp4>)");
});

it("reports votes, comment totals, follower counts and refuses foreign posts", async () => {
  respond({
    ...root,
    children: 6,
    net_votes: 1,
    active_votes: [{ percent: 300 }, { percent: 1 }, { percent: 0 }, { percent: -100 }],
  });
  expect(await publisher.getPostAnalytics([{ postId: nativePostId }])).toMatchObject({
    results: [{ metrics: { likes: 2, comments: 6 }, platformMetrics: { netVotes: 1, downvotes: 1 } }],
  });
  verified();
  respond({ account: username, follower_count: 3, following_count: 0 });
  expect(await publisher.getAccountAnalytics()).toMatchObject({ metrics: { followers: 3, following: 0, posts: 4 } });
  expect(await publisher.getPostAnalytics([{ postId: "bob/other" }])).toMatchObject({
    results: [{ status: "not_found" }],
  });
  expect(request).toHaveBeenCalledTimes(4);
});

it("pages nested comments, excludes unrelated branches and signs a reply to the exact verified parent", async () => {
  const discussion = { a: comment, b: nested, c: { ...comment, parent_author: "someone", permlink: "wrong" }, d: root };
  respond(root);
  respond(discussion);
  const result = await listSocialPostComments(account, post, { limit: 1 });
  if (!result.ok) throw new Error(result.error.message);
  expect(result.data).toMatchObject({
    data: [{ nativeId: "carol/next", kind: "reply", parentNativeId: "bob/first" }],
    nextCursor: "carol/next",
  });
  respond(root);
  respond(discussion);
  const second = await listSocialPostComments(account, post, { limit: 1, cursor: result.data.nextCursor });
  if (!second.ok) throw new Error(second.error.message);
  expect(second.data.data).toMatchObject([{ nativeId: "bob/first", kind: "comment" }]);
  expect(second.data.nextCursor).toBeUndefined();
  respond(nested);
  respond(root);
  verified();
  respond(head());
  confirm();
  const reply = await replyToSocialComment({ account, target, text: " Thanks! " });
  expect(reply).toMatchObject({ ok: true });
  expect(signedCall()).toMatchObject({
    author: username,
    parent_author: "carol",
    parent_permlink: "next",
    body: "Thanks!",
    title: "",
  });
  expect(getSocialActivityCapabilities("steem").has("likes")).toBe(false);
});

it("refuses redirected or disabled replies, exposed keys and revoked posting authority", async () => {
  const reply = (text = "Thanks") => replyToSocialComment({ account, target, text });
  expect(await reply(postingKey)).toMatchObject({ ok: false });
  respond({ ...nested, root_author: "bob" });
  expect(await reply()).toMatchObject({ ok: false, error: { code: "invalid_request" } });
  respond(nested);
  respond({ ...root, allow_replies: false });
  expect(await reply()).toMatchObject({ ok: false, error: { code: "permission_required" } });
  respond(nested);
  respond(root);
  respond(chain);
  respond([{ ...profile, active: authority(publicKey) }]);
  expect(await reply()).toMatchObject({ ok: false, error: { code: "authentication" } });
  expect(request).toHaveBeenCalledTimes(7);
});

it("keeps the posting key out of serialized publishers", () => {
  expect(JSON.stringify(publisher)).not.toContain(auth.postingKey);
});
