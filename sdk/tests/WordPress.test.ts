import {
  getSocialActivityCapabilities,
  likeSocialItem,
  listSocialPostComments,
  PostErrorType,
  replyToSocialComment,
  resolveWordPressSite,
  WordPressPublisher,
} from "../src";
import { getPublisher } from "../src/publishers";

const credentials = { siteId: "42", accessToken: "sensitive-token" };
const options = { wordpress: { credentials, title: "A&B", tags: ["books", "music"] } };
const site = {
  ID: 42,
  name: "Site",
  URL: "https://site.wordpress.com/",
  capabilities: { publish_posts: true, upload_files: true },
};
const connection = {
  platform: "wordpress",
  accountId: "wp-1",
  platformAccountId: "42",
  accessToken: credentials.accessToken,
};
const post = { nativePostId: "8" };
const target = { nativeId: "27", nativePostId: "8", body: "Cool", canLike: true, canReply: true };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("WordPress.com", () => {
  let request: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    request = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
  });
  afterEach(() => {
    request.mockRestore();
  });

  it("verifies the authorized site and blocks switching destinations or following redirects", async () => {
    request.mockResolvedValueOnce(json(site));
    await expect(
      resolveWordPressSite(credentials.accessToken, { blog_id: 42, blog_url: "https://evil.invalid" }),
    ).resolves.toEqual({ siteId: "42", displayName: "Site", username: "site.wordpress.com" });
    expect(request).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/public-api\.wordpress\.com\/rest\/v1\.1\/sites\/42\?/u),
      expect.objectContaining({ redirect: "error", headers: { Authorization: "Bearer sensitive-token" } }),
    );
    await expect(resolveWordPressSite(credentials.accessToken, { blog_id: "42/../me" })).rejects.toThrow(
      "one WordPress.com site",
    );
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(json({ ...site, ID: 80 }));
    await expect(resolveWordPressSite(credentials.accessToken, { blog_id: 42 })).rejects.toThrow("different site");
  });

  it("does not submit a post without publishing permission", async () => {
    request.mockResolvedValueOnce(json({ ...site, capabilities: { publish_posts: false } }));
    const result = await getPublisher("wordpress", options).post({ text: "Hi" });
    expect(result.error).toEqual(PostErrorType.INVALID_CONTENT);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("escapes markup and shortcodes, preserves newlines, and opts out of cross-posting", async () => {
    request
      .mockResolvedValueOnce(json(site))
      .mockResolvedValueOnce(json({ ID: 8, URL: "https://site.wordpress.com/post", status: "publish" }));
    const result = await getPublisher("wordpress", options).post({ text: "**literal** <script>\n[gallery]" });
    expect(result).toMatchObject({ id: "8", url: "https://site.wordpress.com/post", error: PostErrorType.NO_ERROR });
    expect(request.mock.calls[1][0]).toBe(
      "https://public-api.wordpress.com/rest/v1.1/sites/42/posts/new?fields=ID,URL,status",
    );
    const payload = request.mock.calls[1][1]?.body as URLSearchParams;
    expect(payload.get("status")).toBe("publish");
    expect(payload.get("publicize")).toBe("0");
    expect(payload.get("title")).toBe("A&amp;B");
    expect(payload.get("content")).toBe("<p>**literal** &lt;script&gt;<br />&#91;gallery&#93;</p>");
    expect(payload.getAll("tags[]")).toEqual(["books", "music"]);
  });

  it("uses a restricted Markdown vocabulary in the body and keeps titles literal", async () => {
    request.mockResolvedValueOnce(json(site)).mockResolvedValueOnce(json({ ID: 8, status: "publish" }));
    const publisher = getPublisher("wordpress", {
      wordpress: { ...options.wordpress, title: "**[gallery]**", bodyFormat: "markdown" },
    });
    const result = await publisher.post({
      text: [
        "## News",
        "",
        "> **Hello**, _world_!",
        "",
        "3. First item",
        "4. [Read more](https://example.org/p?a=1&b=2)",
        "",
        "Line 1  ",
        "Line 2 and `<script>`",
        "",
        "```js onclick=bad",
        "[gallery] <x>",
        "```",
      ].join("\n"),
    });
    expect(result.error).toBe(PostErrorType.NO_ERROR);
    const payload = request.mock.calls[1][1]?.body as URLSearchParams;
    expect(payload.get("title")).toBe("**&#91;gallery&#93;**");
    const html = payload.get("content");
    expect(html).toContain("<h2>News</h2>");
    expect(html).toContain("<blockquote><p><strong>Hello</strong>, <em>world</em>!</p></blockquote>");
    expect(html).toContain(
      '<ol start="3"><li>First item</li><li><a href="https://example.org/p?a=1&amp;b=2">Read more</a></li></ol>',
    );
    expect(html).toContain("Line 1<br />Line 2 and <code>&lt;script&gt;</code>");
    expect(html).toContain("<pre><code>&#91;gallery&#93; &lt;x&gt;\n</code></pre>");
    expect(html).not.toContain("onclick");
  });

  it("cannot insert HTML, attributes, shortcodes, unsafe links or remote embeds from Markdown", async () => {
    request.mockResolvedValueOnce(json(site)).mockResolvedValueOnce(json({ ID: 8, status: "publish" }));
    const publisher = getPublisher("wordpress", { wordpress: { ...options.wordpress, bodyFormat: "markdown" } });
    const result = await publisher.post({
      text: [
        '<img src="x" onerror="run()"> <script>alert(1)</script> [gallery] &#91;caption&#93;',
        "[bad](javascript:alert(1)) [entity](javascript&#58;alert) [data](data:text/html,test)",
        "[network](//example.org) [creds](https://me:password@example.org/) [local](/admin)",
        '![Photo](https://example.org/image.jpg "untrusted")',
        '[x](https://example.org/?q=%22%20onclick=1 "attacker")',
      ].join("\n"),
    });
    expect(result.error).toBe(PostErrorType.NO_ERROR);
    const html = (request.mock.calls[1][1]?.body as URLSearchParams).get("content");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&#91;gallery&#93; &#91;caption&#93;");
    expect(html).not.toMatch(/<img|<script|\[|\]|title=|<[^>]*\son\w+=/iu);
    expect(html?.match(/<a href="[^"]+">/gu)).toEqual([
      '<a href="https://example.org/image.jpg">',
      '<a href="https://example.org/?q=%22%20onclick=1">',
    ]);
  });

  it("rejects unknown formats and empty Markdown before sending anything", async () => {
    expect(WordPressPublisher.validate({ text: "body" }, { bodyFormat: "html" } as never).isValid).toBe(false);
    const publisher = getPublisher("wordpress", { wordpress: { ...options.wordpress, bodyFormat: "markdown" } });
    const excessive = "[x] ".repeat(500) + "\n\n[x]: https://example.org/" + "a".repeat(900);
    expect(
      WordPressPublisher.validate(
        { text: excessive, media: [{ type: "image", url: "https://site.test/photo" }] },
        { bodyFormat: "markdown" },
      ).isValid,
    ).toBe(false);
    const result = await publisher.post({ text: "[reference]: https://example.org/" });
    expect(result.error).toBe(PostErrorType.INVALID_CONTENT);
    expect(request).not.toHaveBeenCalled();
  });

  it("imports media to the native library and only embeds the returned URL", async () => {
    request
      .mockResolvedValueOnce(json({ media: [{ ID: 99, URL: "https://site.files.wordpress.com/photos.jpg" }] }))
      .mockResolvedValueOnce(json({ ID: 8, status: "publish" }));
    await new WordPressPublisher(options).postContent({
      media: [{ type: "image", url: "https://media.example.org/image.jpg", caption: '"Hello"' }],
    });
    const form = request.mock.calls[0][1]?.body as FormData;
    expect(form.get("media_urls[]")).toBe("https://media.example.org/image.jpg");
    expect(form.get("attrs[0][alt]")).toBe('"Hello"');
    const payload = request.mock.calls[1][1]?.body as URLSearchParams;
    expect(payload.get("content")).toBe(
      '<figure><img src="https://site.files.wordpress.com/photos.jpg" alt="&quot;Hello&quot;" /></figure>',
    );
  });

  it("does not silently publish after a partial upload failure", async () => {
    request
      .mockResolvedValueOnce(json({ media: [{ ID: 99, URL: "https://site.files.wordpress.com/image.jpg" }] }))
      .mockResolvedValueOnce(json({ media: [], errors: ["sensitive-token"] }));
    await expect(
      new WordPressPublisher(options).postContent({
        media: [
          { type: "image", url: "https://media.example.org/1.jpg" },
          { type: "video", url: "https://media.example.org/2.mp4" },
        ],
      }),
    ).rejects.toMatchObject({ errorType: PostErrorType.PREPARATION_ERROR });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid tags, empty content, long titles, and excess media", () => {
    expect(WordPressPublisher.validate({ text: " " }).isValid).toBe(false);
    expect(WordPressPublisher.validate({ text: "Private" }, { visibility: "private" } as never).isValid).toBe(false);
    expect(
      WordPressPublisher.validate({ text: "hi" }, { title: "x".repeat(201), tags: ["a,b"] }).errors.map(
        (item) => item.code,
      ),
    ).toEqual(["title_too_long", "tags_invalid"]);
    expect(
      WordPressPublisher.validate({
        media: Array.from({ length: 11 }, () => ({ type: "image", url: "https://example.com/image.jpg" })),
      }).isValid,
    ).toBe(false);
  });

  it("distinguishes rejected writes from an unknown outcome without exposing provider bodies", async () => {
    request.mockResolvedValueOnce(json(site)).mockResolvedValueOnce(json({ error: "sensitive-token" }, 429));
    const result = await new WordPressPublisher(options).post({ text: "hi" });
    expect(result.error).toBe(PostErrorType.RATE_LIMIT_ERROR);
    expect(JSON.stringify(result)).not.toContain("sensitive-token");
    request.mockResolvedValueOnce(json(site)).mockResolvedValueOnce(json({ ID: 123, status: "pending" }));
    const pending = await new WordPressPublisher(options).post({ text: "hello" });
    expect(pending.error).toBe(PostErrorType.API_ERROR);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("reads lifetime views and counters and falls back without inventing Stats views", async () => {
    const publisher = new WordPressPublisher(options);
    request.mockResolvedValueOnce(json({ views: 5, like_count: 0, discussion: { comment_count: 3 } }));
    const result = await publisher.getPostAnalytics([{ postId: "8" }]);
    expect(result.results[0].metrics).toEqual({ views: 5, likes: 0, comments: 3 });
    request
      .mockResolvedValueOnce(json({}, 403))
      .mockResolvedValueOnce(json({ ID: 8, like_count: 1, discussion: { comment_count: 0 } }));
    const fallback = await publisher.getPostAnalytics([{ postId: "8" }]);
    expect(fallback.results[0].metrics).toEqual({ likes: 1, comments: 0 });
    request.mockResolvedValueOnce(json({ ...site, subscribers_count: 0, post_count: 4 }));
    const account = await publisher.getAccountAnalytics();
    expect(account.metrics).toEqual({ followers: 0, posts: 4 });
    request.mockResolvedValueOnce(json({}, 429));
    const limited = await publisher.getPostAnalytics([{ postId: "8" }]);
    expect(limited.results[0].status).toBe("rate_limited");
  });

  it("pages only approved comments and preserves native reply links without carrying author secrets", async () => {
    expect(getSocialActivityCapabilities("wordpress")).toEqual(new Set(["comments", "replies", "likes"]));
    request.mockResolvedValueOnce(
      json({
        found: 4,
        comments: [
          {
            ID: 27,
            parent: { ID: 4 },
            post: { ID: 8 },
            content: "<p>Good &amp; well</p>",
            i_like: false,
            status: "approved",
            author: { name: "Reader", wpcom_id: 12, email: "private@example.org", ip_address: "secret" },
          },
          { ID: 28, status: "spam" },
        ],
      }),
    );
    const result = await listSocialPostComments(connection, post, { limit: 2 });
    expect(result).toMatchObject({
      ok: true,
      data: {
        nextCursor: "2",
        data: [
          {
            nativeId: "27",
            kind: "reply",
            parentNativeId: "4",
            body: "Good & well",
            canReply: true,
            canLike: true,
            author: { id: "12", name: "Reader" },
          },
        ],
      },
    });
    const url = new URL(String(request.mock.calls[0][0]));
    expect(url.searchParams.get("type")).toBe("comment");
    expect(url.searchParams.get("status")).toBe("approved");
    expect(JSON.stringify(result)).not.toMatch(/private|secret/u);
    expect(await listSocialPostComments(connection, post, { cursor: "https://bad.example" })).toMatchObject({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("writes threaded replies and likes to the receiving site, returning uncertainty after a timeout", async () => {
    request
      .mockResolvedValueOnce(json({ ID: 28, status: "approved", URL: "https://site.wordpress.com/post#comment-28" }))
      .mockResolvedValueOnce(json({ success: true, i_like: true }));
    expect(await replyToSocialComment({ account: connection, target, text: "Thanks <3" })).toMatchObject({
      ok: true,
      data: { nativeId: "28" },
    });
    expect(String(request.mock.calls[0][0])).toBe(
      "https://public-api.wordpress.com/rest/v1.1/sites/42/comments/27/replies/new",
    );
    expect((request.mock.calls[0][1]?.body as URLSearchParams).get("content")).toBe("Thanks &lt;3");
    expect(await likeSocialItem({ account: connection, target })).toEqual({ ok: true, data: { liked: true } });
    expect(await replyToSocialComment({ account: connection, target, text: "Uncertain" })).toMatchObject({
      ok: false,
      error: { code: "uncertain" },
    });
    expect(await likeSocialItem({ account: connection, target: { ...target, nativeId: "../admin" } })).toMatchObject({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(request).toHaveBeenCalledTimes(3);
  });
});
