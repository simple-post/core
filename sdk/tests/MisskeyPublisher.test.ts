import path from "node:path";

import axios from "axios";

import {
  buildReplyOverlay,
  extractChainStep,
  isThreadCapable,
  listSocialPostQuotes,
  likeSocialItem,
  listSocialPostComments,
  MisskeyPublisher,
  post,
  PostErrorType,
  replyToSocialComment,
  verifyMisskeyAccount,
} from "../src";
import { publicInstanceLookup } from "../src/utils/public-instance";

import type { SocialActivityAccount } from "../src";

jest.mock("axios");

const instanceUrl = "https://social.example";
const credentials = { instanceUrl, accessToken: "private-token" };
const options = { misskey: { credentials, visibility: "home" as const, localOnly: true } };
const account: SocialActivityAccount = {
  accountId: "a",
  platform: "misskey",
  platformAccountId: instanceUrl + "#u1",
  accessToken: credentials.accessToken,
  credentials: { instanceUrl },
};
const request = jest.mocked(axios.request);
const respond = (data: unknown, status = 200) => request.mockResolvedValueOnce({ data, status });
const user = {
  id: "u1",
  username: "alice",
  name: "Alice",
  host: null,
  followersCount: 0,
  followingCount: 7,
  notesCount: 8,
};
const root = { id: "9y6k0p", userId: user.id, visibility: "followers", localOnly: false };
const postTarget = { nativePostId: root.id };
const reply = {
  id: "9y8p3",
  userId: "u2",
  user: { id: "u2", username: "bob", host: "remote.example" },
  text: "Hello!",
  cw: "News",
  replyId: root.id,
  visibility: "public",
  localOnly: true,
  myReaction: null,
};
beforeEach(() => request.mockReset());
afterEach(() => jest.restoreAllMocks());

it.each([
  "http://social.example",
  "https://127.0.0.1",
  "https://[::1]",
  "https://example.internal",
  "https://bad@social.example",
  "https://social.example/api",
  "https://social.example?x=1",
])("rejects unsafe server %s without sending credentials", async (origin) => {
  await expect(verifyMisskeyAccount({ ...credentials, instanceUrl: origin })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it("pins the HTTPS origin, verifies a local account and never follows redirects", async () => {
  respond(user);
  await expect(verifyMisskeyAccount({ ...credentials, instanceUrl: instanceUrl + "/" })).resolves.toMatchObject({
    platformAccountId: account.platformAccountId,
    username: "alice@social.example",
    instanceUrl,
  });
  expect(request.mock.calls[0][0]).toMatchObject({
    url: instanceUrl + "/api/i",
    method: "POST",
    data: {},
    headers: { Authorization: "Bearer private-token" },
    lookup: publicInstanceLookup,
    proxy: false,
    maxRedirects: 0,
  });
  respond({ ...user, host: "remote.example" });
  await expect(verifyMisskeyAccount(credentials)).rejects.toThrow();
  respond({ error: credentials.accessToken }, 302);
  await expect(verifyMisskeyAccount(credentials)).rejects.not.toThrow(credentials.accessToken);
  expect(request).toHaveBeenCalledTimes(3);
});
it.each([
  { published: false },
  { privacyStatus: "private" },
  { publishMode: "draft" },
  { visibility: "specified" },
  { localOnly: "false" },
  { replyToId: "../note" },
])("blocks incompatible delivery options before uploads", async (invalid) => {
  const result = await post({
    platforms: ["misskey"],
    content: { text: "Restricted" },
    options: { misskey: { ...options.misskey, ...invalid } as typeof options.misskey },
  });
  expect(result.get("misskey")?.error).toBe(PostErrorType.INVALID_CONTENT);
  expect(request).not.toHaveBeenCalled();
});
it("checks independent text, content warning, file and server limits", async () => {
  expect(MisskeyPublisher.validate({ text: "🍎".repeat(3000) }, { spoilerText: "a".repeat(100) }).isValid).toBe(true);
  expect(MisskeyPublisher.validate({ text: "x" }, { spoilerText: "a".repeat(101) }).isValid).toBe(false);
  expect(
    MisskeyPublisher.validate({ media: Array.from({ length: 17 }, () => ({ type: "image", path: "a" })) }).isValid,
  ).toBe(false);
  respond(user);
  respond({ maxNoteTextLength: 4 });
  const result = await new MisskeyPublisher(options).post({ text: "Hello" });
  expect(result.error).toBe(PostErrorType.INVALID_CONTENT);
  expect(request).toHaveBeenCalledTimes(2);
});
it("publishes with credentials from the environment and preserves local-only visibility", async () => {
  const env = process.env;
  process.env = { ...env, MISSKEY_ACCESS_TOKEN: credentials.accessToken, MISSKEY_INSTANCE_URL: instanceUrl };
  try {
    respond(user);
    respond({ maxNoteTextLength: 3000 });
    respond({ createdNote: { id: "note1" } });
    const result = await post({
      platforms: ["misskey"],
      content: { text: "Hello" },
      options: { misskey: { localOnly: true, visibility: "home", spoilerText: "Spoilers" } },
    });
    expect(result.get("misskey")).toMatchObject({
      id: "note1",
      url: instanceUrl + "/notes/note1",
      error: PostErrorType.NO_ERROR,
    });
    expect(request.mock.calls.at(-1)?.[0]).toMatchObject({
      url: instanceUrl + "/api/notes/create",
      data: { visibility: "home", localOnly: true, text: "Hello", cw: "Spoilers" },
    });
  } finally {
    process.env = env;
  }
});
it("uploads to Drive first and refuses an unmarked sensitive upload", async () => {
  const publisher = new MisskeyPublisher({ misskey: { ...options.misskey, sensitive: true } });
  jest.spyOn(publisher, "validateReadiness").mockResolvedValue([]);
  // eslint-disable-next-line unicorn/prefer-module -- Jest runs these tests as CommonJS.
  const source = path.join(__dirname, "fixtures/portrait.mp4");
  const content = {
    media: [{ type: "video" as const, path: source, contentType: "video/mp4", description: "A video" }],
  };
  respond({ id: "v", isSensitive: false });
  await expect(publisher.post(content)).resolves.toMatchObject({ error: PostErrorType.PREPARATION_ERROR });
  expect(request).toHaveBeenCalledTimes(1);
  respond({ id: "v2", isSensitive: true });
  respond({ createdNote: { id: "note2" } });
  await expect(publisher.post(content)).resolves.toMatchObject({ id: "note2" });
  expect(request.mock.calls[1][0].url).toBe(instanceUrl + "/api/drive/files/create");
  expect(request.mock.calls[2][0].data).toMatchObject({ fileIds: ["v2"], visibility: "home", localOnly: true });
});
it("never retries an uncertain note creation and redacts provider errors", async () => {
  const publisher = new MisskeyPublisher(options);
  jest.spyOn(publisher, "validateReadiness").mockResolvedValue([]);
  respond({ error: { message: credentials.accessToken } }, 503);
  const result = await publisher.post({ text: "Hello" });
  expect(result.error).toBe(PostErrorType.API_ERROR);
  expect(JSON.stringify(result)).not.toContain(credentials.accessToken);
  expect(request).toHaveBeenCalledTimes(1);
});
it("uses native reply IDs and keeps both audience constraints for threads and Renotes", async () => {
  const publisher = new MisskeyPublisher(options);
  jest.spyOn(publisher, "validateReadiness").mockResolvedValue([]);
  expect(isThreadCapable("misskey")).toBe(true);
  const step = extractChainStep("misskey", { id: root.id, error: PostErrorType.NO_ERROR });
  const overlay = buildReplyOverlay("misskey", { parentPostId: step?.postId });
  if (overlay?.platform !== "misskey") throw new Error("Missing Misskey reply.");
  respond(root);
  respond({ createdNote: reply });
  const result = await publisher.post({ text: "More" }, { misskey: { ...options.misskey, ...overlay.options } });
  expect(result.id).toBe(reply.id);
  expect(request.mock.calls.at(-1)?.[0].data).toMatchObject({
    replyId: root.id,
    visibility: "followers",
    localOnly: true,
  });
  for (const quote of [true, false]) {
    respond(root);
    respond({ createdNote: { id: "note3", renoteId: root.id } });
    const target = { postId: root.id };
    const published = quote
      ? await publisher.quote({ text: "Review" }, target, options)
      : await publisher.repost(target, options);
    expect(published.id).toBe("note3");
    expect(request.mock.calls.at(-1)?.[0].data).toMatchObject({
      renoteId: root.id,
      visibility: "followers",
      localOnly: true,
    });
  }
});
it("normalizes counters without inventing views and isolates missing posts", async () => {
  respond({ ...root, reactions: { "❤": 2, "🍰": 4 }, renoteCount: 0, repliesCount: 2 });
  respond({ error: { code: "NO_SUCH_NOTE" } }, 400);
  respond(user);
  const publisher = new MisskeyPublisher(options);
  const { results } = await publisher.getPostAnalytics([{ postId: root.id }, { postId: "gone" }]);
  expect(results[0].metrics).toEqual({ likes: 6, comments: 2, shares: 0 });
  expect(results[0].platformMetrics).toEqual({ reactionCount: 6, repliesCount: 2, renoteCount: 0 });
  expect(results[1].status).toBe("not_found");
  await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({
    status: "ok",
    metrics: { followers: 0, following: 7, posts: 8 },
  });
});

async function listReply() {
  respond([
    reply,
    { ...reply, id: "private", visibility: "specified" },
    { ...reply, id: "different", replyId: "other" },
  ]);
  const result = await listSocialPostComments(account, postTarget, { limit: 3 });
  if (!result.ok) throw new Error("Expected replies.");
  expect(result.data).toMatchObject({
    nextCursor: "different",
    data: [{ nativeId: reply.id, body: "News\nHello!", author: { username: "bob@remote.example" } }],
  });
  return result.data.data[0];
}
it("paginates direct replies, excludes specified recipients and retains the narrower audience", async () => {
  const target = await listReply();
  respond([]);
  await listSocialPostComments(account, postTarget, { cursor: "different" });
  expect(request.mock.calls[1][0].data).toMatchObject({ untilId: "different", noteId: root.id });
  respond(root);
  respond(reply);
  respond({ createdNote: { id: "sent", replyId: reply.id } });
  await expect(replyToSocialComment({ account, target, text: "Thanks!" })).resolves.toMatchObject({
    ok: true,
    data: { nativeId: "sent" },
  });
  expect(request.mock.calls.at(-1)?.[0].data).toMatchObject({
    replyId: reply.id,
    visibility: "followers",
    localOnly: true,
  });
});
it("filters plain Renotes, preserves quote metadata and never replaces an existing emoji", async () => {
  const quote = { ...reply, renoteId: root.id, replyId: null };
  respond([quote, { ...quote, id: "plain", text: null }]);
  const result = await listSocialPostQuotes(account, postTarget);
  if (!result.ok) throw new Error("Expected quotes.");
  expect(result.data.data).toHaveLength(1);
  const target = { ...result.data.data[0], kind: undefined };
  respond(root);
  respond({ ...quote, myReaction: "🍰" });
  await expect(likeSocialItem({ account, target })).resolves.toEqual({ ok: true, data: { liked: true } });
  expect(request).toHaveBeenCalledTimes(3);
  respond(root);
  respond(quote);
  respond("", 204);
  await expect(likeSocialItem({ account, target })).resolves.toEqual({ ok: true, data: { liked: true } });
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({
    url: instanceUrl + "/api/notes/reactions/create",
    data: { noteId: quote.id, reaction: "❤" },
  });
});
it("refuses a stale target, a cross-server cursor or a reply without server metadata", async () => {
  const target = await listReply();
  respond(root);
  respond({ ...reply, replyId: "other" });
  await expect(replyToSocialComment({ account, target, text: "Hello" })).resolves.toMatchObject({ ok: false });
  await expect(likeSocialItem({ account, target: { ...target, replyTarget: undefined } })).resolves.toMatchObject({
    ok: false,
  });
  await expect(
    listSocialPostComments(account, postTarget, { cursor: "https://other.example/" }),
  ).resolves.toMatchObject({ ok: false });
  expect(request).toHaveBeenCalledTimes(3);
});
it("reports rate limits and uncertain replies without resending", async () => {
  request.mockResolvedValueOnce({ status: 429, data: {}, headers: { "retry-after": "31" } });
  await expect(listSocialPostComments(account, postTarget)).resolves.toMatchObject({
    ok: false,
    error: { code: "rate_limited", retryAfterSeconds: 31 },
  });
  const target = await listReply();
  respond(root);
  respond(reply);
  respond({ createdNote: { id: "bad", replyId: "other" } });
  await expect(replyToSocialComment({ account, target, text: "Hi" })).resolves.toMatchObject({
    ok: false,
    error: { code: "uncertain" },
  });
  expect(request).toHaveBeenCalledTimes(5);
});
