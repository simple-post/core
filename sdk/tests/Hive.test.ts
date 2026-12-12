import { cryptoUtils, PrivateKey, Signature, type SignedTransaction } from "@hiveio/dhive";
import axios from "axios";

import {
  HivePublisher,
  likeSocialItem,
  listSocialPostComments,
  post,
  PostErrorType,
  replyToSocialComment,
  verifyHiveConnection,
} from "../src";
import { rememberPermanentLink } from "../src/utils/permanent-media-link";
import { publicInstanceLookup } from "../src/utils/public-instance";

import type { MediaInspection } from "../src/utils/media-inspection";

const key = PrivateKey.fromSeed("unit test only, never use on chain");
const publicKey = key.createPublic();
const credentials = { username: "author", postingKey: key.toString() };
const options = { hive: { credentials } };
const account = {
  accountId: "account",
  platform: "hive",
  platformAccountId: "author",
  accessToken: credentials.postingKey,
  username: "author",
};
const authority = { weight_threshold: 1, key_auths: [[publicKey.toString(), 1]] };
const other = { weight_threshold: 1, key_auths: [["separate-key", 1]] };
const user = { name: "author", posting: authority, owner: other, active: other, memo_key: "separate-key" };
const mainnet = "beeab0de00000000000000000000000000000000000000000000000000000000";
const head = { head_block_number: 112_464_228, head_block_id: "06b41164ba7c9d899a3483ec3d928a600c30a1d0" };
const root = { author: "author", permlink: "entry", depth: 0, created: "2026-01-02T03:04:05", children: 2 };
const comment = {
  author: "alice",
  permlink: "comment",
  depth: 1,
  parent_author: "author",
  parent_permlink: "entry",
  body: "Interesting!",
  created: "2026-02-02T03:04:05",
};
const child = {
  ...comment,
  author: "reader",
  permlink: "response",
  depth: 2,
  parent_author: "alice",
  parent_permlink: "comment",
  created: "2026-02-02T03:04:06",
};
const rows = { "reader/response": child, "author/entry": root, "alice/comment": comment };
const target = {
  nativeId: "reader/response",
  nativePostId: "author/entry",
  body: "Interesting!",
  canReply: true,
  canLike: false,
};
const broadcast = "condenser_api.broadcast_transaction_synchronous";
const json = (result: unknown) => ({ status: 200, data: { id: 1, jsonrpc: "2.0", result } });
let request: jest.SpyInstance;
let responses: Record<string, unknown>;
let tx: SignedTransaction | undefined;
beforeEach(() => {
  tx = undefined;
  responses = {
    "condenser_api.get_config": { HIVE_CHAIN_ID: mainnet },
    "condenser_api.get_accounts": [user],
    "condenser_api.get_dynamic_global_properties": { ...head, time: new Date().toISOString().slice(0, 19) },
    "bridge.get_discussion": rows,
  };
  request = jest.spyOn(axios, "request").mockImplementation(async ({ data: raw }) => {
    const data = raw as { method: string; params: unknown[] };
    if (data.method === broadcast) {
      tx = data.params[0] as SignedTransaction;
      return json({ id: cryptoUtils.generateTrxId(tx), block_num: head.head_block_number + 1, expired: false });
    }
    if (Object.hasOwn(responses, data.method)) return json(responses[data.method]);
    throw new Error("Unexpected RPC call.");
  });
});
afterEach(() => jest.restoreAllMocks());

it("verifies the selected account's posting authority without transmitting any key material", async () => {
  const result = await verifyHiveConnection(credentials);
  expect(result).toMatchObject({ id: "author", username: "author" });
  expect(JSON.stringify(result)).not.toContain(credentials.postingKey);
  for (const [req] of request.mock.calls) {
    expect(req).toMatchObject({
      url: "https://api.hive.blog",
      method: "POST",
      maxRedirects: 0,
      proxy: false,
      lookup: publicInstanceLookup,
    });
    expect(JSON.stringify(req)).not.toContain(credentials.postingKey);
    expect(JSON.stringify(req)).not.toContain(publicKey.toString());
  }
});
it.each(["master password", "P" + credentials.postingKey, "not-a-key", publicKey.toString()])(
  "rejects non-posting credential formats before networking",
  async (postingKey) => {
    await expect(verifyHiveConnection({ ...credentials, postingKey })).rejects.toThrow("dedicated");
    expect(request).not.toHaveBeenCalled();
  },
);
it.each([
  { owner: authority },
  { active: authority },
  { memo_key: publicKey.toString() },
  { posting: other },
  { name: "different-user" },
  { posting: { ...authority, weight_threshold: 2 } },
  { active: null },
  { memo_key: null },
])("refuses shared, insufficient or unverifiable signing authority", async (overrides) => {
  responses["condenser_api.get_accounts"] = [{ ...user, ...overrides }];
  await expect(verifyHiveConnection(credentials)).rejects.toThrow("dedicated");
  expect(tx).toBeUndefined();
});
it("never signs on a different chain, wrong block header or stale head", async () => {
  responses["condenser_api.get_config"] = { HIVE_CHAIN_ID: "0".repeat(64) };
  await expect(verifyHiveConnection(credentials)).rejects.toThrow("mainnet");
  responses["condenser_api.get_config"] = { HIVE_CHAIN_ID: mainnet };
  for (const change of [{ head_block_number: 9 }, { time: "2020-01-01T00:00:00" }]) {
    responses["condenser_api.get_dynamic_global_properties"] = {
      ...head,
      time: new Date().toISOString().slice(0, 19),
      ...change,
    };
    const result = await new HivePublisher(options).post({ text: "Hi" });
    expect(result.error).not.toBe(PostErrorType.NO_ERROR);
    expect(tx).toBeUndefined();
  }
});
it("signs only a locally constructed top-level comment with Hive's mainnet domain", async () => {
  const text = "# Heading\n\n![Photo](https://site.example/image.png)";
  const result = await post({
    platforms: ["hive"],
    content: { text },
    options: { hive: { credentials, tags: ["news", "photos"] } },
  });
  expect(result.get("hive")).toMatchObject({
    error: PostErrorType.NO_ERROR,
    id: expect.stringMatching(/^author\/sp-/u),
  });
  expect(tx?.operations).toEqual([
    [
      "comment",
      {
        author: "author",
        permlink: expect.stringMatching(/^sp-/u),
        parent_author: "",
        parent_permlink: "news",
        title: "Heading",
        body: text,
        json_metadata: JSON.stringify({ app: "simplepost/1.0", format: "markdown", tags: ["news", "photos"] }),
      },
    ],
  ]);
  expect(tx?.extensions).toEqual([]);
  expect(tx?.signatures).toHaveLength(1);
  const signature = Signature.fromString(tx!.signatures[0]);
  expect(publicKey.verify(cryptoUtils.transactionDigest(tx!, Buffer.from(mainnet, "hex")), signature)).toBe(true);
  expect(publicKey.verify(cryptoUtils.transactionDigest(tx!, Buffer.alloc(32)), signature)).toBe(false);
  expect(JSON.stringify(request.mock.calls)).not.toContain(credentials.postingKey);
});
it("validates public delivery, files, signed data, key disclosure and UTF-8 byte lengths", async () => {
  for (const settings of [
    { title: "🗞".repeat(65) },
    { tags: ["news", "news"] },
    { tags: ["hive-123456"] },
    { tags: ["Bad tag"] },
    { visibility: "private" },
    { published: false },
    { operations: [["vote", {}]] },
    { permlink: "old-post" },
    { status: "draft" },
    { title: credentials.postingKey },
  ])
    expect(HivePublisher.validate({ text: "News" }, settings as never).isValid).toBe(false);
  expect(HivePublisher.validate({ text: "Hi\n" + credentials.postingKey }).isValid).toBe(false);
  expect(HivePublisher.validate({ text: "Hi\n" + "漢".repeat(20_000) }).isValid).toBe(false);
  expect(
    HivePublisher.validate({ text: "Hi", media: [{ type: "image", url: "https://example.net/photo.jpg" }] }).isValid,
  ).toBe(true);
  expect(request).not.toHaveBeenCalled();
});
it("prevents a recent author from sending a second top-level post too soon", async () => {
  responses["condenser_api.get_accounts"] = [{ ...user, last_root_post: new Date().toISOString().slice(0, 19) }];
  const result = await new HivePublisher(options).post({ text: "News" });
  expect(result.error).toBe(PostErrorType.RATE_LIMIT_ERROR);
  expect(tx).toBeUndefined();
});
it("requires a matching transaction receipt and never resubmits after an ambiguous error", async () => {
  const send = request.getMockImplementation();
  request.mockImplementation((arg) =>
    arg.data.method === broadcast ? Promise.resolve(json({ id: "wrong", block_num: 1, expired: false })) : send!(arg),
  );
  const result = await new HivePublisher(options).post({ text: "Hello" });
  expect(result.error).toBe(PostErrorType.API_ERROR);
  expect(result.message).toContain("before retrying");
  expect(request.mock.calls.filter(([arg]) => arg.data.method === broadcast)).toHaveLength(1);
});
it("returns only reported engagement metrics, omits downvotes from likes and pins post ownership", async () => {
  responses["bridge.get_post"] = {
    ...root,
    stats: { total_votes: 3 },
    reblogs: 0,
    active_votes: [{ rshares: 1 }, { rshares: 0 }, { rshares: -5 }],
  };
  responses["bridge.get_profile"] = { name: "author", stats: { followers: 50, following: 0 }, post_count: 72 };
  const publisher = new HivePublisher(options);
  const report = await publisher.getPostAnalytics([{ postId: "author/entry" }, { postId: "other/entry" }]);
  expect(report.results[0].metrics).toEqual({ likes: 1, comments: 2, shares: 0 });
  expect(report.results[0].platformMetrics).toEqual({ total_votes: 3 });
  expect(report.results[1].status).toBe("not_found");
  await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({
    metrics: { posts: 72, followers: 50, following: 0 },
  });
});
it("pages nested replies only from the verified root and excludes missing parents", async () => {
  responses["bridge.get_discussion"] = {
    ...rows,
    "other/comment": { ...comment, author: "other", parent_permlink: "another-entry" },
  };
  const page = await listSocialPostComments(account, target, { limit: 1 });
  expect(page).toMatchObject({
    ok: true,
    data: {
      nextCursor: target.nativeId,
      data: [{ nativeId: target.nativeId, parentNativeId: "alice/comment", canLike: false }],
    },
  });
  const next = await listSocialPostComments(account, target, { cursor: target.nativeId });
  expect(next).toMatchObject({ ok: true, data: { data: [{ nativeId: "alice/comment", kind: "comment" }] } });
  await expect(likeSocialItem({ account, target })).resolves.toMatchObject({
    ok: false,
    error: { code: "unsupported" },
  });
  expect(tx).toBeUndefined();
});
it("refetches the discussion and only signs a reply against a current descendant", async () => {
  const input = { account, target, text: "Thanks!" };
  const reply = await replyToSocialComment(input);
  expect(reply).toMatchObject({ ok: true, data: { nativeId: expect.stringMatching(/^author\/sp-/u) } });
  expect(tx?.operations).toEqual([
    [
      "comment",
      expect.objectContaining({
        author: "author",
        title: "",
        parent_author: "reader",
        parent_permlink: "response",
        body: "Thanks!",
      }),
    ],
  ]);
  responses["bridge.get_discussion"] = { ...rows, "reader/response": { ...child, parent_author: "missing" } };
  await expect(replyToSocialComment(input)).resolves.toMatchObject({ ok: false, error: { code: "not_found" } });
  expect(request.mock.calls.filter(([arg]) => arg.data.method === broadcast)).toHaveLength(1);
});
it("redacts network errors and never replays an uncertain reply", async () => {
  const send = request.getMockImplementation();
  request.mockImplementation((arg) =>
    arg.data.method === broadcast ? Promise.reject(new Error(credentials.postingKey)) : send!(arg),
  );
  const result = await replyToSocialComment({ account, target, text: "Thanks" });
  expect(result).toMatchObject({ ok: false, error: { code: "uncertain" } });
  expect(JSON.stringify(result)).not.toContain(credentials.postingKey);
  expect(request.mock.calls.filter(([arg]) => arg.data.method === broadcast)).toHaveLength(1);
});

it("signs Markdown using only the original image and video links in a mixed-platform publish", async () => {
  const image = "https://cdn.example/photo.jpg";
  const video = "https://cdn.example/walk.mp4";
  const staged = { type: "image" as const, url: "https://staging.example/temp_photo.jpg", path: "/tmp/photo.jpg" };
  rememberPermanentLink(staged, image);
  const media = [{ ...staged }, { type: "video" as const, url: video }];
  const cache = new Map<string, Promise<MediaInspection>>([
    [image, Promise.resolve({ size: 1024, contentType: "image/jpeg", width: 100, height: 100 })],
    [
      video,
      Promise.resolve({
        size: 1024,
        contentType: "video/mp4",
        video: {
          size: 1024,
          width: 640,
          height: 480,
          durationSec: 6,
          fps: 24,
          codec: "h264",
          pixelFormat: "yuv420p",
          sampleAspectRatio: "1:1",
        },
      }),
    ],
  ]);
  const result = await new HivePublisher(options).post({ media }, options, cache);
  expect(result.error).toBe(PostErrorType.NO_ERROR);
  expect(tx?.operations).toEqual([
    [
      "comment",
      expect.objectContaining({
        title: "Media",
        body: `![Image](<${image}>)\n\n[Video](<${video}>)`,
        json_metadata: JSON.stringify({ app: "simplepost/1.0", format: "markdown", tags: ["blog"], image: [image] }),
      }),
    ],
  ]);
  expect(JSON.stringify(tx)).not.toContain(staged.url);
});

it("rejects local paths, private or temporary URLs, key material and unsafe Markdown links", () => {
  for (const url of [
    undefined,
    "http://cdn.example/photo.jpg",
    "https://admin:pw@cdn.example/img",
    "https://127.0.0.1/image",
    "https://cdn.internal/photo.jpg",
    "https://cdn.example/temp_123_photo.jpg",
    "https://cdn.example/image.jpg?signature=test",
    "https://cdn.example/#private",
    "https://cdn.example/>)![other](<https://tracker.example/img",
    "https://cdn.example/" + credentials.postingKey,
  ])
    expect(
      HivePublisher.validate({ text: "Photo", media: [{ type: "image", path: "/tmp/img.jpg", url }] }).isValid,
    ).toBe(false);
});

it("includes image metadata and its repeated Markdown links in the UTF-8 byte budget", () => {
  const photo = { type: "image" as const, url: "https://cdn.example/" + "a".repeat(1950) + ".jpg" };
  const photos = Array.from({ length: 10 }, () => photo);
  const text = "Heading\n" + "漢".repeat(10_000);
  expect(HivePublisher.validate({ media: photos }).isValid).toBe(true);
  expect(HivePublisher.validate({ media: [...photos, photo] }).isValid).toBe(false);
  expect(HivePublisher.validate({ text, media: photos.slice(0, 7) }).isValid).toBe(true);
  expect(HivePublisher.validate({ text, media: photos }).isValid).toBe(false);
});

it("keeps the posting key out of serialized publishers", () => {
  expect(JSON.stringify(new HivePublisher(options))).not.toContain(credentials.postingKey);
});
