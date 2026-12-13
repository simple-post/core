import { feedContent, feedPreviewData } from "@/lib/feed/content";
import { addFeedPostSchema } from "@/lib/feed/schemas";

const input = addFeedPostSchema.parse({
  platform: "x",
  postId: "300",
  publishedAt: "2026-12-03T10:00:00+01:00",
  author: { displayName: "Ada", username: "ada", profilePictureUrl: "https://example.com/ada.jpg" },
  text: "Agreed",
  media: [{ type: "video", url: "https://example.com/v.mp4", thumbnailUrl: "https://example.com/v.jpg" }],
  replyTo: [
    {
      author: { username: "babbage" },
      text: "Parent",
      publishedAt: "2026-12-03T08:00:00Z",
      quote: { author: { username: "grace" }, text: "Nested quote" },
    },
  ],
  quote: { author: { username: "hopper" }, unavailable: true },
  bluesky: undefined,
});

it("stores only the renderable content", () => {
  expect(feedContent(input)).toEqual({
    author: input.author,
    text: "Agreed",
    media: input.media,
    replyTo: input.replyTo,
    quote: { author: { username: "hopper" }, text: "", unavailable: true },
  });
});

it("maps stored content to preview data for a published post", () => {
  const data = feedPreviewData(
    { platform: "x", publishedAt: "2026-12-03T09:00:00.000Z", content: feedContent(input) },
    {
      locale: "de",
      theme: "light",
    },
  );
  expect(data).toMatchObject({
    platform: "x",
    locale: "de",
    theme: "light",
    publishedAt: "2026-12-03T09:00:00.000Z",
    threadLayout: "expand",
    account: { platform: "x", displayName: "Ada", username: "ada", profilePicture: "https://example.com/ada.jpg" },
    message: "Agreed",
    media: [{ type: "video", url: "https://example.com/v.mp4", thumbnailUrl: "https://example.com/v.jpg" }],
    replyTo: [
      {
        account: { username: "babbage", displayName: null, profilePicture: null },
        message: "Parent",
        quote: { account: { username: "grace" }, message: "Nested quote" },
      },
    ],
    quote: { account: { username: "hopper" }, unavailable: true },
  });
});

it.each([
  [{ platform: "x", postId: "abc" }, "X post IDs are numeric."],
  [{ platform: "bluesky", postId: "https://bsky.app/profile/a/post/b" }, "Bluesky post IDs are at:// URIs"],
  [{ platform: "threads", postId: "abc" }, "Threads media IDs are numeric."],
  [{ platform: "x", author: {} }, "Provide a displayName or username"],
  [{ platform: "x", media: [{ type: "image", url: "javascript:alert(1)" }] }, "Invalid URL"],
  [{ platform: "x", publishedAt: "yesterday" }, "Invalid ISO datetime"],
])("rejects invalid agent input %j", (override, message) => {
  const result = addFeedPostSchema.safeParse({
    publishedAt: "2026-12-03T10:00:00Z",
    author: { username: "ada" },
    ...override,
  });
  expect(result.success).toBe(false);
  expect(JSON.stringify(result.error?.issues)).toContain(message);
});

it("rejects an X status link that points to a different action target", () => {
  expect(addFeedPostSchema.safeParse({ ...input, url: "https://x.com/ada/status/301" }).success).toBe(false);
  expect(addFeedPostSchema.safeParse({ ...input, url: "https://twitter.com/ada/status/300?s=1" }).success).toBe(true);
});

it("requires complete Bluesky root references for replies with action metadata", () => {
  const postId = "at://did:plc:abc/app.bsky.feed.post/1";
  const rootUri = "at://did:plc:def/app.bsky.feed.post/2";
  const post = { ...input, platform: "bluesky", postId };
  expect(addFeedPostSchema.safeParse({ ...post, bluesky: { cid: "cid" } }).success).toBe(false);
  expect(addFeedPostSchema.safeParse({ ...post, bluesky: { cid: "cid", rootUri } }).success).toBe(false);
  expect(addFeedPostSchema.safeParse({ ...post, bluesky: { cid: "cid", rootUri, rootCid: "root" } }).success).toBe(
    true,
  );
  expect(addFeedPostSchema.safeParse({ ...post, replyTo: [], bluesky: { cid: "cid" } }).success).toBe(true);
});
