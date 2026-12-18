import { buildPublishedFirstCommentState, normalizeFirstCommentSettings } from "@/lib/first-comment/settings";
import { buildFirstCommentTargets } from "@/lib/first-comment/targets";
import { validatePostContent } from "@/lib/validation/post-content-validation";

describe("first comment settings and state", () => {
  it("normalizes missing, negative, and oversized values", () => {
    expect(normalizeFirstCommentSettings(undefined)).toEqual({
      enabled: false,
      text: "",
      delayMinutes: 0,
    });
    expect(normalizeFirstCommentSettings({ enabled: true, text: "Hello", delayMinutes: -5 })).toEqual({
      enabled: true,
      text: "Hello",
      delayMinutes: 0,
    });
    expect(normalizeFirstCommentSettings({ enabled: true, text: "Hello", delayMinutes: 99_999 })).toEqual({
      enabled: true,
      text: "Hello",
      delayMinutes: 10_080,
    });
  });

  it("computes immediate vs delayed published states", () => {
    const publishedAt = new Date("2026-12-18T12:00:00.000Z");
    const accounts = [{ id: "x-1", platform: "x", scope: "tweet.write" }];
    const accountResults = {
      "x-1": {
        accountId: "x-1",
        platform: "x",
        success: true,
        postId: "tweet-1",
        completedAt: publishedAt.toISOString(),
      },
    };

    expect(
      buildPublishedFirstCommentState({
        enabled: true,
        text: "Immediate comment",
        delayMinutes: 0,
        accountResults,
        accounts,
        publishedAt,
      }),
    ).toEqual({
      firstCommentDueAt: publishedAt,
      firstCommentStatus: "pending",
      shouldDispatchImmediately: true,
    });

    expect(
      buildPublishedFirstCommentState({
        enabled: true,
        text: "Delayed comment",
        delayMinutes: 30,
        accountResults,
        accounts,
        publishedAt,
      }),
    ).toEqual({
      firstCommentDueAt: new Date("2026-12-18T12:30:00.000Z"),
      firstCommentStatus: "scheduled",
      shouldDispatchImmediately: false,
    });

    expect(
      buildPublishedFirstCommentState({
        enabled: false,
        text: "Disabled",
        delayMinutes: 0,
        accountResults,
        accounts,
        publishedAt,
      }),
    ).toEqual({
      firstCommentDueAt: null,
      firstCommentStatus: "not_applicable",
      shouldDispatchImmediately: false,
    });
  });
});

describe("first comment target resolution", () => {
  it("resolves eligible targets, checks opt-in scopes, skips stories and unsupported platforms", () => {
    const targets = buildFirstCommentTargets({
      accounts: [
        { id: "x-1", platform: "x", scope: "tweet.write" },
        { id: "bsky-1", platform: "bluesky", scope: "atproto" },
        { id: "fb-ok", platform: "facebook", scope: "pages_manage_posts,pages_manage_engagement" },
        { id: "fb-no-scope", platform: "facebook", scope: "pages_manage_posts" },
        { id: "ig-story", platform: "instagram", scope: "instagram_business_manage_comments" },
        { id: "ig-both", platform: "instagram", scope: "instagram_business_manage_comments" },
        { id: "tiktok-1", platform: "tiktok", scope: "video.publish" },
      ],
      accountOptions: {
        "ig-story": { placement: "story" },
        "ig-both": { placement: "both" },
      },
      accountResults: {
        "x-1": {
          accountId: "x-1",
          platform: "x",
          success: true,
          postId: "tweet-1",
          completedAt: "2026-12-18T12:00:00Z",
        },
        "bsky-1": {
          accountId: "bsky-1",
          platform: "bluesky",
          success: true,
          postId: "at://did:plc:abc/app.bsky.feed.post/1",
          platformData: { uri: "at://did:plc:abc/app.bsky.feed.post/1", cid: "bafy-cid" },
          completedAt: "2026-12-18T12:00:00Z",
        },
        "fb-ok": {
          accountId: "fb-ok",
          platform: "facebook",
          success: true,
          postId: "page_1",
          completedAt: "2026-12-18T12:00:00Z",
        },
        "fb-no-scope": {
          accountId: "fb-no-scope",
          platform: "facebook",
          success: true,
          postId: "page_2",
          completedAt: "2026-12-18T12:00:00Z",
        },
        "ig-story": {
          accountId: "ig-story",
          platform: "instagram",
          success: true,
          postId: "story-1",
          completedAt: "2026-12-18T12:00:00Z",
        },
        "ig-both": {
          accountId: "ig-both",
          platform: "instagram",
          success: true,
          postId: "fallback-id",
          placementResults: [
            { placement: "story", success: true, postId: "ig-story-id" },
            { placement: "post", success: true, postId: "ig-feed-id", postUrl: "https://instagram.com/p/feed" },
          ],
          completedAt: "2026-12-18T12:00:00Z",
        },
        "tiktok-1": {
          accountId: "tiktok-1",
          platform: "tiktok",
          success: true,
          postId: "tt-1",
          completedAt: "2026-12-18T12:00:00Z",
        },
      },
    });

    expect(targets).toEqual([
      { accountId: "x-1", postId: "tweet-1", postUrl: undefined },
      {
        accountId: "bsky-1",
        postId: "at://did:plc:abc/app.bsky.feed.post/1",
        postUrl: undefined,
        uri: "at://did:plc:abc/app.bsky.feed.post/1",
        cid: "bafy-cid",
      },
      { accountId: "fb-ok", postId: "page_1", postUrl: undefined },
      { accountId: "ig-both", postId: "ig-feed-id", postUrl: "https://instagram.com/p/feed" },
    ]);
  });
});

describe("first comment validation", () => {
  it("flags empty text as an error and reports platform-specific warnings and length limits", () => {
    const emptyResult = validatePostContent({
      message: "Main post",
      media: [],
      accounts: [{ id: "x-1", platform: "x", scope: "tweet.write" }],
      firstComment: { enabled: true, text: "   ", delayMinutes: 0 },
    });
    expect(emptyResult.summary.isValid).toBe(false);
    expect(emptyResult.summary.errors.some((e) => e.code === "first_comment_empty")).toBe(true);

    const mixedResult = validatePostContent({
      message: "Main post",
      media: [{ id: "m1", url: "https://example.com/a.jpg", type: "image", filename: "a.jpg", size: 1024 }],
      accounts: [
        { id: "x-1", platform: "x", scope: "tweet.write" },
        { id: "fb-1", platform: "facebook", scope: "pages_manage_posts" },
        { id: "ig-1", platform: "instagram", scope: "instagram_business_manage_comments" },
        { id: "tt-1", platform: "tiktok", scope: "video.publish" },
      ],
      accountOptions: {
        "ig-1": { placement: "story" },
      },
      firstComment: { enabled: true, text: "a".repeat(290), delayMinutes: 10 },
    });

    expect(mixedResult.summary.errors.some((e) => e.code === "first_comment_too_long" && e.platform === "x")).toBe(
      true,
    );
    expect(
      mixedResult.summary.warnings.some(
        (w) => w.code === "first_comment_permission_required" && w.platform === "facebook",
      ),
    ).toBe(true);
    expect(
      mixedResult.summary.warnings.some(
        (w) => w.code === "first_comment_story_unsupported" && w.platform === "instagram",
      ),
    ).toBe(true);
    expect(
      mixedResult.summary.warnings.some((w) => w.code === "first_comment_not_supported" && w.platform === "tiktok"),
    ).toBe(true);
  });
});
