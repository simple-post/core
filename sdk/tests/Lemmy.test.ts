import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import axios from "axios";

import {
  LemmyPublisher,
  listSocialPostComments,
  likeSocialItem,
  replyToSocialComment,
  loginLemmy,
  verifyLemmyConnection,
  post,
  PostErrorType,
} from "../src";
import { publicInstanceLookup } from "../src/utils/public-instance";

const origin = "https://home.example";
const credentials = {
  instanceUrl: origin,
  community: "!news@elsewhere.example",
  accessToken: "sensitive-session",
  personId: 5,
  communityId: 19,
};
const account = {
  accountId: "account",
  platform: "lemmy",
  platformAccountId: origin + "#5/19",
  accessToken: credentials.accessToken,
  credentials,
};
const options = { lemmy: { credentials } };
const community = { id: 19, name: "news", actor_id: "https://elsewhere.example/c/news", local: false };
const person = { id: 5, name: "author", local: true };
const counts = { post_count: 27, comment_count: 89 };
const self = { local_user_view: { person, counts } };
const entry = { id: 8, creator_id: 5, community_id: 19, locked: false };
const reader = { id: 12, name: "author", actor_id: "https://other.example/u/author" };
const comment = { id: 8, creator_id: 12, post_id: 8, content: "Interesting", path: "0.1.8" };
const row = { post: entry, comment, creator: reader, community };
const target = { nativeId: "comment:8", nativePostId: "8", canReply: true, canLike: true, body: "Interesting" };
let request: jest.SpyInstance;
const respond = (data: unknown, status = 200) => request.mockResolvedValueOnce({ data, status });
function connected(v4 = false) {
  if (v4) {
    respond({ version: "1.0.0" });
    respond({ local_user_view: { person: { ...person, ...counts } } });
    respond({ community_view: { community: { ...community, actor_id: undefined, ap_id: community.actor_id } } });
  } else {
    respond({ my_user: self, version: "0.19.22" });
    respond({ community_view: { community } });
  }
}
beforeEach(() => {
  request = jest.spyOn(axios, "request").mockRejectedValue(new Error("sensitive-session"));
});
afterEach(() => jest.restoreAllMocks());

it.each([
  "http://home.example",
  "https://127.0.0.1",
  "https://[::1]",
  "https://host.local",
  "https://me:password@home.example",
  "https://home.example/path",
  "https://home.example:1234",
])("rejects unsafe origin %s before authentication", async (instanceUrl) => {
  await expect(verifyLemmyConnection({ ...credentials, instanceUrl })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it("authenticates once on the selected server and pins identity and federated community", async () => {
  respond({ version: "0.19.22", site_view: {} });
  respond({ jwt: credentials.accessToken });
  const token = await loginLemmy({ instanceUrl: origin, username: "author", password: "secret", totp: "012345" });
  expect(token).toBe(credentials.accessToken);
  expect(request.mock.calls[1][0]).toMatchObject({
    url: origin + "/api/v3/user/login",
    maxRedirects: 0,
    proxy: false,
    lookup: publicInstanceLookup,
    data: { username_or_email: "author", password: "secret", totp_2fa_token: "012345" },
  });
  connected();
  const result = await verifyLemmyConnection(credentials);
  expect(result).toMatchObject({
    id: account.platformAccountId,
    username: "author@home.example",
    metadata: { apiVersion: "v3", communityId: 19, personId: 5, community: "news@elsewhere.example" },
  });
  expect(JSON.stringify(result)).not.toContain(credentials.accessToken);
  expect(request.mock.calls[3][0]).toMatchObject({
    url: origin + "/api/v3/community?name=news%40elsewhere.example",
    headers: { Authorization: "Bearer " + token },
  });
});
it("negotiates native v4 on a dual API host without replaying login", async () => {
  respond({ version: "1.0.0-nightly", site_view: {} });
  respond({ error: "forbidden", message: "private-password" }, 403);
  await expect(loginLemmy({ instanceUrl: origin, username: "person", password: "private-password" })).rejects.toThrow(
    "denied",
  );
  expect(request.mock.calls[1][0].url).toBe(origin + "/api/v4/account/auth/login");
  expect(request).toHaveBeenCalledTimes(2);
});
it("rejects a changed user, community origin, community ID, or restricted community without sending", async () => {
  respond({ my_user: self });
  await expect(verifyLemmyConnection({ ...credentials, personId: 9 })).rejects.toThrow();
  for (const props of [
    { actor_id: "https://wrong.example/c/news" },
    { id: 18 },
    { posting_restricted_to_mods: true },
  ]) {
    respond({ my_user: self });
    respond({ community_view: { community: { ...community, ...props } } });
    const result = await new LemmyPublisher(options).post({ text: "News" });
    expect(result.error).toBe(PostErrorType.INVALID_CONTENT);
  }
  expect(request.mock.calls.every(([arg]) => arg.method === "GET")).toBe(true);
});
it("validates the title, link, image and delivery options", () => {
  expect(LemmyPublisher.validate({ text: "news" }, { link: "javascript:alert(1)" }).isValid).toBe(false);
  expect(LemmyPublisher.validate({ text: "news" }, { link: "http://127.0.0.1/path" }).isValid).toBe(false);
  expect(LemmyPublisher.validate({ text: "news" }, { published: false } as never).isValid).toBe(false);
  expect(LemmyPublisher.validate({ text: "news" }, { title: "line\nbreak" }).isValid).toBe(false);
  expect(
    LemmyPublisher.validate(
      { text: "news", media: [{ url: "https://example.org/i.jpg", type: "image" }] },
      { link: "https://example.org" },
    ).isValid,
  ).toBe(false);
  expect(
    LemmyPublisher.validate({ text: "news", media: [{ url: "https://example.org/v.mp4", type: "video" }] }).isValid,
  ).toBe(false);
});
it("publishes first-line titles and links on the home instance without rewriting the Markdown body", async () => {
  connected();
  respond({ post_view: { post: entry } });
  const text = "# An announcement\n\n**Hello**";
  const result = await post({
    platforms: ["lemmy"],
    content: { text },
    options: { lemmy: { credentials, link: "https://example.net", sensitive: true } },
  });
  expect(result.get("lemmy")).toMatchObject({ id: "8", url: origin + "/post/8", error: PostErrorType.NO_ERROR });
  expect(request.mock.calls[2][0]).toMatchObject({
    url: origin + "/api/v3/post",
    method: "POST",
    data: { body: text, community_id: 19, name: "An announcement", nsfw: true, url: "https://example.net" },
  });
});
it.each([false, true])("uploads an image with alt text through the selected instance (v4=%s)", async (v4) => {
  const dir = await mkdtemp(path.join(tmpdir(), "lemmy-test-"));
  try {
    const file = path.join(dir, "test.png");
    await writeFile(
      file,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFElEQVQYlWNgaGDAhxhGpRkwwwAASPgyAXwpbRUAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    connected(v4);
    const route = origin + (v4 ? "/api/v4/image" : "/pictrs/image");
    respond(
      v4
        ? { image_url: route + "/abc.png", filename: "abc.png" }
        : { msg: "ok", files: [{ file: "abc.png", delete_token: "private-delete" }] },
    );
    respond({ post_view: { post: entry } });
    const result = await new LemmyPublisher({ lemmy: { credentials, altText: "Green square" } }).post({
      text: "Look here",
      media: [{ type: "image", path: file, contentType: "image/png" }],
    });
    expect(result).toMatchObject({ id: "8" });
    const upload = request.mock.calls.at(-2)?.[0];
    expect(upload.url).toBe(route);
    expect(upload.data.get("images[]")).toMatchObject({ type: "image/png" });
    expect(request.mock.calls.at(-1)?.[0].data).toMatchObject({ url: route + "/abc.png", alt_text: "Green square" });
    expect(JSON.stringify(result)).not.toContain("private-delete");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("never retries an uncertain write or returns error details containing the token", async () => {
  connected();
  const result = await new LemmyPublisher(options).post({ text: "News" });
  expect(result.error).toBe(PostErrorType.API_ERROR);
  expect(JSON.stringify(result)).not.toContain(credentials.accessToken);
  expect(request).toHaveBeenCalledTimes(3);
});
it.each([false, true])(
  "reads post and user counters with zero upvotes, preserving score and downvotes (v4=%s)",
  async (v4) => {
    const publisher = new LemmyPublisher(options);
    connected(v4);
    const totals = { upvotes: 0, score: -2, downvotes: 2, comments: 3 };
    respond({ post_view: v4 ? { post: { ...entry, ...totals } } : { post: entry, counts: totals } });
    const response = await publisher.getPostAnalytics([{ postId: "8" }]);
    expect(response.results[0]).toMatchObject({
      status: "ok",
      metrics: { likes: 0, comments: 3 },
      platformMetrics: { score: -2, downvotes: 2 },
    });
    connected(v4);
    await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({
      status: "ok",
      metrics: { posts: 27 },
      platformMetrics: { comment_count: 89 },
    });
  },
);
it.each([false, true])("paginates only comments on owned posts and preserves nested references (v4=%s)", async (v4) => {
  connected(v4);
  const rows = [
    row,
    { ...row, post: { ...entry, community_id: 20 } },
    { ...row, comment: { ...comment, deleted: true } },
  ];
  respond(v4 ? { items: rows, next_page: "opaque" } : { comments: rows });
  const result = await listSocialPostComments(
    account,
    { nativePostId: "8" },
    { cursor: v4 ? "page-token" : "2", limit: 3 },
  );
  expect(result).toMatchObject({
    ok: true,
    data: {
      nextCursor: v4 ? "opaque" : "3",
      data: [
        {
          nativeId: "comment:8",
          parentNativeId: "comment:1",
          kind: "reply",
          author: { username: "author@other.example" },
        },
      ],
    },
  });
  const url = new URL(request.mock.calls.at(-1)?.[0].url);
  expect(url.searchParams.get("sort")).toBe(v4 ? "new" : "New");
  expect(url.searchParams.get(v4 ? "page_cursor" : "page")).toBe(v4 ? "page-token" : "2");
});
it.each([false, true])(
  "revalidates parents for replies and upvotes with version-specific request shapes (v4=%s)",
  async (v4) => {
    connected(v4);
    respond({ comment_view: row });
    respond({ comment_view: { ...row, comment: { id: 55, creator_id: 5, post_id: 8, path: "0.1.8.55" } } });
    await expect(replyToSocialComment({ account, target, text: "Thanks!" })).resolves.toMatchObject({
      ok: true,
      data: { nativeId: "comment:55" },
    });
    expect(request.mock.calls.at(-1)?.[0].data).toEqual({ content: "Thanks!", post_id: 8, parent_id: 8 });
    connected(v4);
    respond({ comment_view: row });
    respond({ comment_view: { ...row, ...(v4 ? { comment_actions: { vote_is_upvote: true } } : { my_vote: 1 }) } });
    await expect(likeSocialItem({ account, target })).resolves.toEqual({ ok: true, data: { liked: true } });
    expect(request.mock.calls.at(-1)?.[0].data).toEqual(
      v4 ? { comment_id: 8, is_upvote: true } : { comment_id: 8, score: 1 },
    );
  },
);
it("blocks stale targets and does not retry an uncertain reply", async () => {
  connected();
  respond({ comment_view: { ...row, post: { ...entry, creator_id: 99 } } });
  await expect(replyToSocialComment({ account, target, text: "No" })).resolves.toMatchObject({
    ok: false,
    error: { code: "not_found" },
  });
  connected();
  respond({ comment_view: row });
  await expect(replyToSocialComment({ account, target, text: "Thanks" })).resolves.toMatchObject({
    ok: false,
    error: { code: "uncertain" },
  });
  expect(request.mock.calls.filter(([arg]) => arg.method === "POST")).toHaveLength(1);
});

it("checks vote policies, locks and the connected user's identity before sending an action", async () => {
  connected(true);
  respond({
    items: ["disable", "local", "subscribed", "all"].map((comment_upvotes) => ({
      ...row,
      community: { ...community, comment_upvotes },
      comment: { ...comment, locked: true },
    })),
  });
  const result = await listSocialPostComments(account, { nativePostId: "8" });
  expect(result).toMatchObject({
    ok: true,
    data: { data: [{ canReply: false, canLike: false }, { canLike: false }, { canLike: false }, { canLike: true }] },
  });
  const bad = { ...account, credentials: { ...credentials, personId: "5" } };
  await expect(likeSocialItem({ account: bad, target })).resolves.toMatchObject({
    ok: false,
    error: { code: "authentication" },
  });
  expect(request.mock.calls.every(([arg]) => arg.method === "GET")).toBe(true);
});
