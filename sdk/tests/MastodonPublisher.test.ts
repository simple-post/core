import dns from "node:dns";
import path from "node:path";

import axios from "axios";

import {
  buildReplyOverlay,
  extractChainStep,
  isThreadCapable,
  listSocialPostQuotes,
  likeSocialItem,
  listSocialPostComments,
  MastodonPublisher,
  post,
  PostErrorType,
  replyToSocialComment,
  verifyMastodonAccount,
} from "../src";
import { mastodonLookup, normalizeMastodonInstance } from "../src/publishers/mastodon/client";
import { getCredentialsFromEnv, mergeOptions } from "../src/utils/credentials";

import type { SocialActivityAccount } from "../src";

jest.mock("axios");

// eslint-disable-next-line unicorn/prefer-module -- Jest runs these tests as CommonJS.
const fixturePath = path.join(__dirname, "fixtures/portrait.mp4");
const instanceUrl = "https://social.example";
const credentials = { instanceUrl, accessToken: "example-token" };
const options = { mastodon: { credentials, visibility: "private" as const } };
const account: SocialActivityAccount = {
  accountId: "a",
  platform: "mastodon",
  platformAccountId: `${instanceUrl}#42`,
  accessToken: credentials.accessToken,
  credentials: { instanceUrl },
};
const request = jest.mocked(axios.request);
const respond = (data: unknown, status = 200) => request.mockResolvedValueOnce({ data, status });
const user = {
  id: "42",
  username: "alice",
  display_name: "Alice",
  following_count: 10,
  followers_count: 0,
  statuses_count: 170,
};
const fixture = { id: "112345678901234567", url: "https://social.example/@alice/112345678901234567" };
const reply = {
  id: "112345678901234568",
  in_reply_to_id: fixture.id,
  content: "<p>Hello &amp; welcome<br>back</p>",
  account: { id: "7", acct: "bob@remote.example" },
  visibility: "private",
};
beforeEach(() => request.mockReset());
afterEach(() => jest.restoreAllMocks());

it.each([
  "http://social.example",
  "https:social.example",
  "https://social.example/../",
  "https://social.example?",
  "https://admin:x@social.example",
  "https://127.0.0.1",
  "https://[::1]",
  "https://0x7f000001",
  "https://example.internal",
  "https://social.example:444",
  "https://social.example/api",
  "https://social.example/?key=s",
])("rejects unsafe instance %s", (value) => {
  expect(() => normalizeMastodonInstance(value)).toThrow();
  expect(request).not.toHaveBeenCalled();
});

it("blocks mixed DNS results at connection time", () => {
  jest.spyOn(dns, "lookup").mockImplementation(((
    _host: string,
    _opts: unknown,
    callback: (e: null, answers: unknown[]) => void,
  ) => {
    callback(null, [
      { address: "8.8.8.8", family: 4 },
      { address: "::ffff:10.1.1.1", family: 6 },
    ]);
  }) as typeof dns.lookup);
  const cb = jest.fn();
  mastodonLookup("social.example", { all: true }, cb);
  expect(cb).toHaveBeenCalledWith(expect.any(Error), []);
});

it("scopes identity to a verified server and prevents proxy or redirect leakage", async () => {
  respond(user);
  await expect(verifyMastodonAccount({ ...credentials, instanceUrl: instanceUrl + "/" })).resolves.toMatchObject({
    platformAccountId: account.platformAccountId,
    username: "alice@social.example",
    instanceUrl,
  });
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "GET",
      url: instanceUrl + "/api/v1/accounts/verify_credentials",
      lookup: mastodonLookup,
      maxRedirects: 0,
      proxy: false,
      headers: expect.objectContaining({ Authorization: "Bearer example-token" }),
    }),
  );
});

it("merges environment credentials without losing the audience", () => {
  const old = process.env;
  try {
    process.env = { ...old, MASTODON_INSTANCE_URL: instanceUrl, MASTODON_ACCESS_TOKEN: credentials.accessToken };
    expect(mergeOptions(getCredentialsFromEnv(), { mastodon: { visibility: "private" } }).mastodon).toEqual(
      options.mastodon,
    );
  } finally {
    process.env = old;
  }
});

it("posts once with an idempotency key and preserves the native permalink", async () => {
  respond(user);
  respond({ configuration: { statuses: { max_characters: 500 } } });
  respond(fixture);
  const results = await post({
    platforms: ["mastodon"],
    content: { text: "Hello" },
    options: { mastodon: { ...options.mastodon, spoilerText: "News", sensitive: true } },
  });
  expect(results.get("mastodon")).toMatchObject({ ...fixture, error: PostErrorType.NO_ERROR });
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith(
    expect.objectContaining({
      url: instanceUrl + "/api/v1/statuses",
      method: "POST",
      headers: expect.objectContaining({ "Idempotency-Key": expect.any(String) }),
      data: { status: "Hello", spoiler_text: "News", visibility: "private", sensitive: true },
    }),
  );
});

it("rejects overlong warnings, excess media and stricter server limits before writing", async () => {
  expect(MastodonPublisher.validate({ text: "a".repeat(490) }, { spoilerText: "b".repeat(11) }).isValid).toBe(false);
  expect(MastodonPublisher.validate({ text: "https://example.com/" + "a".repeat(600) }).isValid).toBe(true);
  expect(
    MastodonPublisher.validate({
      media: [
        { type: "image", path: "a" },
        { type: "video", path: "b" },
      ],
    }).isValid,
  ).toBe(false);
  respond(user);
  respond({ configuration: { statuses: { max_characters: 4 } } });
  const result = await new MastodonPublisher(options).post({ text: "hello" });
  expect(result.error).toBe(PostErrorType.INVALID_CONTENT);
  expect(request).toHaveBeenCalledTimes(2);
});

it("waits for asynchronous media processing before attaching the resulting ID", async () => {
  respond({ id: "81", url: null }, 202);
  respond({ id: "81", url: "https://media.example/video.mp4" });
  respond(fixture);
  const result = await new MastodonPublisher(options).postContent(
    {
      media: [
        {
          type: "video",
          path: fixturePath,
          contentType: "video/mp4",
          description: "A video",
        },
      ],
    },
    options,
  );
  expect(result.id).toBe(fixture.id);
  expect(request.mock.calls.map(([config]) => config.url)).toEqual(
    ["v2/media", "v1/media/81", "v1/statuses"].map((p) => instanceUrl + "/api/" + p),
  );
  expect(request.mock.calls[2][0].data).toMatchObject({ media_ids: ["81"] });
});

it("redacts provider errors and never claims a failed attachment was published", async () => {
  respond({ error: credentials.accessToken }, 422);
  await expect(
    new MastodonPublisher(options).postContent({
      media: [{ type: "video", path: fixturePath }],
    }),
  ).rejects.toMatchObject({
    errorType: PostErrorType.PREPARATION_ERROR,
    message: expect.not.stringContaining(credentials.accessToken),
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it("maps available metrics, keeps IDs intact and isolates failures", async () => {
  respond({ ...fixture, reblogs_count: 4, favourites_count: 0, replies_count: 2 });
  respond({ error: credentials.accessToken }, 404);
  respond(user);
  const publisher = new MastodonPublisher(options);
  const { results } = await publisher.getPostAnalytics([{ postId: fixture.id }, { postId: "2" }]);
  expect(results[0].metrics).toEqual({ shares: 4, likes: 0, comments: 2 });
  expect(results[0].platformMetrics).toEqual({ reblogs_count: 4, favourites_count: 0, replies_count: 2 });
  expect(results[1]).toMatchObject({ status: "not_found", metrics: {} });
  expect(JSON.stringify(results)).not.toContain(credentials.accessToken);
  await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({
    status: "ok",
    metrics: { followers: 0, following: 10, posts: 170 },
    platformMetrics: { followers_count: 0, following_count: 10, statuses_count: 170 },
  });
});

it("pages federated replies and favourites them without including direct messages", async () => {
  const context = { descendants: [{ ...reply, id: "112345678901234569", visibility: "direct" }, reply] };
  respond(context);
  respond(context);
  respond({ ...reply, favourited: true });
  const result = await listSocialPostComments(account, { nativePostId: fixture.id }, { limit: 1 });
  if (!result.ok) throw new Error(result.error.message);
  const target = result.data.data[0];
  expect(target).toMatchObject({
    nativeId: reply.id,
    body: "Hello & welcome\nback",
    canReply: true,
    canLike: true,
    author: { username: "bob@remote.example" },
  });
  expect(result.data.nextCursor).toBe(reply.id);
  await expect(
    listSocialPostComments(account, { nativePostId: fixture.id }, { cursor: result.data.nextCursor }),
  ).resolves.toMatchObject({ ok: true, data: { data: [] } });
  await expect(likeSocialItem({ account, target })).resolves.toMatchObject({ ok: true, data: { liked: true } });
  expect(request.mock.calls[2][0].url).toBe(instanceUrl + "/api/v1/statuses/" + reply.id + "/favourite");
});

it("retains a private audience when replying and reports ambiguous delivery", async () => {
  respond({ descendants: [reply] });
  respond({ ...fixture, id: "22" });
  const result = await listSocialPostComments(account, { nativePostId: fixture.id });
  if (!result.ok) throw new Error(result.error.message);
  const input = { account, target: result.data.data[0], text: "Thanks!" };
  await expect(replyToSocialComment(input)).resolves.toMatchObject({ ok: true, data: { nativeId: "22" } });
  expect(request.mock.calls[1][0].data).toMatchObject({
    in_reply_to_id: reply.id,
    status: "@bob@remote.example Thanks!",
    visibility: "private",
  });
  request.mockRejectedValueOnce(new Error(credentials.accessToken));
  await expect(replyToSocialComment(input)).resolves.toMatchObject({
    ok: false,
    error: { code: "uncertain", message: expect.not.stringContaining(credentials.accessToken) },
  });
});

it("rejects invalid IDs, malicious cursors, and forged reply targets before requests", async () => {
  await expect(listSocialPostComments(account, { nativePostId: "../accounts" })).resolves.toMatchObject({ ok: false });
  await expect(
    listSocialPostComments(account, { nativePostId: "123" }, { cursor: "https://evil.example/" }),
  ).resolves.toMatchObject({ ok: false });
  await expect(
    replyToSocialComment({
      account,
      target: { nativeId: "12", nativePostId: "1", body: "x", canReply: true },
      text: "Thanks!",
    }),
  ).resolves.toMatchObject({ ok: false });
  expect(request).not.toHaveBeenCalled();
});

it("chains thread segments using native IDs without rounding", async () => {
  expect(isThreadCapable("mastodon")).toBe(true);
  const step = extractChainStep("mastodon", { id: fixture.id, error: PostErrorType.NO_ERROR });
  const overlay = buildReplyOverlay("mastodon", { parentPostId: step?.postId });
  if (overlay?.platform !== "mastodon") throw new Error("Missing thread overlay.");
  respond(reply);
  await new MastodonPublisher(options).postContent(
    { text: "More" },
    { mastodon: { ...options.mastodon, ...overlay.options } },
  );
  expect(request.mock.calls[0][0].data).toMatchObject({ in_reply_to_id: fixture.id, visibility: "private" });
});

it("uses quote cursors only from the same server and limits replies to the root audience", async () => {
  const path = instanceUrl + "/api/v1/statuses/" + fixture.id + "/quotes";
  request.mockResolvedValueOnce({
    status: 200,
    data: [{ ...reply, visibility: "public" }],
    headers: { link: "<" + path + '?limit=40&max_id=37>; rel="next"' },
  });
  const target = { nativePostId: fixture.id, platformData: { visibility: "private" } };
  await expect(listSocialPostQuotes(account, target)).resolves.toMatchObject({
    ok: true,
    data: { nextCursor: "37", data: [{ kind: "quote", replyTarget: { visibility: "private" } }] },
  });
  request.mockResolvedValueOnce({
    status: 200,
    data: [],
    headers: { link: '<https://elsewhere.example/?max_id=1>; rel="next"' },
  });
  const next = await listSocialPostQuotes(account, target, { cursor: "37" });
  expect(next).toEqual({ ok: true, data: { data: [] } });
  expect(request.mock.calls[1][0].url).toBe(path + "?limit=40&max_id=37");
});

it("boosts with the narrower audience and records the boost ID", async () => {
  respond({ ...fixture, visibility: "unlisted" });
  respond({ id: "44", reblog: fixture });
  const result = await new MastodonPublisher(options).repost({ postId: fixture.id }, options);
  expect(result).toMatchObject({ id: "44", error: PostErrorType.NO_ERROR });
  expect(request.mock.calls[1][0]).toMatchObject({
    url: instanceUrl + "/api/v1/statuses/" + fixture.id + "/reblog",
    data: { visibility: "private" },
  });
});

it("only submits native quotes on servers supporting quoted_status_id", async () => {
  const publisher = new MastodonPublisher(options);
  jest.spyOn(publisher, "validateReadiness").mockResolvedValue([]);
  respond({ api_versions: { mastodon: 5 } });
  const unsupported = await publisher.quote({ text: "Opinion" }, { postId: fixture.id }, options);
  expect(unsupported.error).toBe(PostErrorType.INVALID_CONTENT);
  expect(request).toHaveBeenCalledTimes(1);
  respond({ api_versions: { mastodon: 7 } });
  respond({ id: "55", quote: { state: "accepted", quoted_status: fixture } });
  const result = await publisher.quote({ text: "Opinion" }, { postId: fixture.id }, options);
  expect(result.error).toBe(PostErrorType.NO_ERROR);
  expect(request.mock.calls[2][0].data).toMatchObject({ quoted_status_id: fixture.id });
});

it("rejects foreign privacy controls before contacting a Mastodon server", async () => {
  request.mockClear();
  const mastodon = { ...options.mastodon, published: false };
  const result = await post({
    platforms: ["mastodon"],
    content: { text: "Restricted" },
    options: { mastodon },
  });
  expect(result.get("mastodon")?.error).toBe(PostErrorType.INVALID_CONTENT);
  expect(request).not.toHaveBeenCalled();
});
