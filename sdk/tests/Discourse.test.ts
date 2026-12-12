import path from "node:path";

import axios from "axios";

import {
  DiscoursePublisher,
  verifyDiscourseConnection,
  likeSocialItem,
  listSocialPostComments,
  replyToSocialComment,
  post,
} from "../src";

// eslint-disable-next-line unicorn/prefer-module -- Jest runs these tests as CommonJS.
const fixture = path.join(__dirname, "fixtures", "portrait.mp4");
const credentials = {
  instanceUrl: "https://forum.example.org",
  apiKey: "private-test-key",
  username: "alice",
  categoryId: 7,
};
const options = { discourse: { credentials, title: "A long enough topic title" } };
const account = {
  accountId: "saved",
  platform: "discourse",
  platformAccountId: "https://forum.example.org#11/7",
  accessToken: credentials.apiKey,
  username: "alice",
  credentials: { instanceUrl: credentials.instanceUrl, categoryId: 7 },
};
const topic = { id: 3, archetype: "regular", category_id: 7, posts_count: 3, views: 123, like_count: 8 };
const comment = {
  id: 44,
  username: "bob",
  post_number: 3,
  topic_id: 3,
  post_type: 1,
  cooked: "<p>Text &amp; a question</p>",
  actions_summary: [{ id: 2, can_act: true }],
};

describe("Discourse category", () => {
  let request: jest.SpyInstance;
  function respond(data: unknown, status = 200) {
    request.mockResolvedValueOnce({ data, status });
  }
  function connected() {
    respond({ current_user: { id: 11, username: "alice" } });
    respond({ category: { id: 7, name: "Announcements", permission: 1 } });
  }
  beforeEach(() => {
    request = jest.spyOn(axios, "request").mockRejectedValue(new Error("Unexpected request"));
  });
  afterEach(() => {
    request.mockRestore();
  });
  it("refuses draft and private delivery settings before contacting the provider", async () => {
    for (const setting of [
      { privacyStatus: "private" },
      { published: false },
      { publishMode: "draft" },
      { publishAt: "2030-01-01" },
    ]) {
      const result = await post({
        platforms: ["discourse"],
        content: { text: "Restricted post" },
        options: { discourse: { ...options.discourse, ...setting } },
      });
      expect(result.get("discourse")?.error).toBe("INVALID_CONTENT");
    }
    expect(request).not.toHaveBeenCalled();
  });
  it("uses a native synchronous upload and embeds the returned short URL", async () => {
    connected();
    respond({ short_url: "upload://file123.mp4" });
    respond({ id: 500, topic_id: 3, post_number: 1 });
    const result = await post({
      platforms: ["discourse"],
      content: { text: "Watch this", media: [{ type: "video", path: fixture }] },
      options,
    });
    expect(result.get("discourse")).toMatchObject({ id: "3" });
    const form = request.mock.calls[2][0].data as FormData;
    expect(form.get("file")).toMatchObject({ name: "attachment.mp4", type: "video/mp4" });
    expect(form.get("synchronous")).toBe("true");
    expect(request.mock.calls[3][0].data.raw).toContain("![video](upload://file123.mp4)");
  });
  it("validates the origin, authenticated identity and category before saving", async () => {
    for (const instanceUrl of [
      "http://forum.org",
      "https://127.0.0.1",
      "https://[::1]",
      "https://forum.org/a",
      "https://user:pass@forum.org",
      "https://host.internal",
    ]) {
      await expect(verifyDiscourseConnection({ ...credentials, instanceUrl })).rejects.toThrow();
    }
    expect(request).not.toHaveBeenCalled();
    connected();
    await expect(verifyDiscourseConnection(credentials)).resolves.toMatchObject({
      id: account.platformAccountId,
      metadata: account.credentials,
    });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://forum.example.org/session/current.json",
        lookup: expect.any(Function),
        maxRedirects: 0,
        proxy: false,
        headers: expect.objectContaining({ "Api-Key": credentials.apiKey, "Api-Username": "alice" }),
      }),
    );
    respond({ current_user: { id: 11, username: "someone-else" } });
    await expect(verifyDiscourseConnection(credentials)).rejects.toThrow("credentials");
  });
  it("uses the topic ID for a published topic and preserves the exact raw body", async () => {
    connected();
    respond({ id: 500, topic_id: 3, post_number: 1 });
    const result = await post({
      platforms: ["discourse"],
      content: { text: "Hello, this is a topic with some content." },
      options,
    });
    expect(result.get("discourse")).toMatchObject({ id: "3", url: "https://forum.example.org/t/3" });
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "POST",
        data: { title: options.discourse.title, raw: "Hello, this is a topic with some content.", category: 7 },
      }),
    );
    expect(DiscoursePublisher.validate({ text: "t".repeat(256) }).isValid).toBe(false);
  });
  it("separates topic totals, missing data and forum account statistics", async () => {
    const publisher = new DiscoursePublisher(options);
    respond(topic);
    await expect(publisher.getPostAnalytics([{ postId: "3" }])).resolves.toMatchObject({
      results: [{ metrics: { likes: 8, comments: 2, views: 123 } }],
    });
    respond({ user_summary: { post_count: 16, likes_received: 28, topic_count: 9 } });
    await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({
      metrics: { posts: 16, totalLikes: 28 },
      platformMetrics: { topic_count: 9 },
    });
    respond({ errors: ["private-test-key"] }, 429);
    const result = await publisher.getPostAnalytics([{ postId: "3" }]);
    expect(result.results[0].status).toBe("rate_limited");
    expect(JSON.stringify(result)).not.toContain(credentials.apiKey);
  });
  it("pages native IDs and replies by topic-relative number, not database ID", async () => {
    respond({ ...topic, post_stream: { stream: [40, 42, 44], posts: [{ id: 40 }] } });
    respond({ post_stream: { posts: [comment] } });
    const result = await listSocialPostComments(account, { nativePostId: "3" }, { limit: 1 });
    expect(result).toMatchObject({
      ok: true,
      data: {
        nextCursor: "44",
        data: [{ nativeId: "3:44", body: "Text & a question", canLike: true, canReply: true }],
      },
    });
    if (!result.ok) throw new Error("Missing comment");
    const target = result.data.data[0];
    const visible = { ...topic, post_stream: { stream: [40, 44], posts: [comment] } };
    respond(visible);
    respond({ id: 50, topic_id: 3, post_number: 4 });
    await expect(replyToSocialComment({ account, target, text: "Thanks!" })).resolves.toMatchObject({
      ok: true,
      data: { nativeId: "3:50", nativeUrl: "https://forum.example.org/t/3/4" },
    });
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { topic_id: 3, reply_to_post_number: 3, raw: "Thanks!" } }),
    );
    respond(visible);
    respond({ id: 44 });
    await expect(likeSocialItem({ account, target })).resolves.toMatchObject({ ok: true });
    respond(visible);
    respond({ action: "enqueued" });
    await expect(replyToSocialComment({ account, target, text: "Hi" })).resolves.toMatchObject({
      ok: false,
      error: { code: "uncertain" },
    });
  });
  it("pages moved posts without losing out-of-order IDs", async () => {
    const moved = { ...comment, id: 900, post_number: 2 };
    const stream = { ...topic, post_stream: { stream: [40, 900, 44], posts: [moved, comment] } };
    respond(stream);
    respond(stream);
    await expect(listSocialPostComments(account, { nativePostId: "3" }, { limit: 1 })).resolves.toMatchObject({
      ok: true,
      data: { data: [{ nativeId: "3:900" }], nextCursor: "900" },
    });
    await expect(
      listSocialPostComments(account, { nativePostId: "3" }, { limit: 1, cursor: "900" }),
    ).resolves.toMatchObject({ ok: true, data: { data: [{ nativeId: "3:44" }] } });
  });
  it("does not act on cached items moved by a moderator", async () => {
    const target = {
      nativeId: "3:44",
      nativePostId: "3",
      replyTarget: { postNumber: 3, postId: 44 },
      body: "hello",
      canReply: true,
      canLike: true,
    };
    respond({ ...topic, category_id: 55 });
    await expect(replyToSocialComment({ account, target, text: "reply" })).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    respond({ ...topic, post_stream: { stream: [40, 44], posts: [{ ...comment, topic_id: 12 }] } });
    await expect(likeSocialItem({ account, target })).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(request.mock.calls.every(([req]) => req.method === "GET")).toBe(true);
  });
  it("does not display another category or private message", async () => {
    respond({ ...topic, category_id: 9 });
    respond({ ...topic, archetype: "private_message" });
    for (let i = 0; i < 2; i++)
      await expect(listSocialPostComments(account, { nativePostId: "3" })).resolves.toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
  });
});
