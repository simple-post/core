import axios from "axios";

import {
  FIRST_COMMENT_CAPABLE_PLATFORMS,
  FIRST_COMMENT_DEFAULT_SCOPE_PLATFORMS,
  getFirstCommentMaxLength,
  hasFirstCommentPermission,
  isFirstCommentCapablePlatform,
} from "../src/platform-names";
import { FacebookPublisher } from "../src/publishers/facebook";
import { ForemPublisher } from "../src/publishers/forem";
import { InstagramPublisher } from "../src/publishers/instagram";
import { LinkedInPublisher } from "../src/publishers/linkedin";
import { PinterestPublisher } from "../src/publishers/pinterest";
import { TelegramPublisher } from "../src/publishers/telegram";
import { ThreadsPublisher } from "../src/publishers/threads";
import { TikTokPublisher } from "../src/publishers/tiktok";
import { XPublisher } from "../src/publishers/x";
import { YouTubePublisher } from "../src/publishers/youtube";
import { PostErrorType } from "../src/types";
import { FirstCommentSettingsSchema } from "../src/types/api";

jest.mock("axios");
jest.mock("../src/utils/s3", () => ({
  S3MediaUploader: jest.fn().mockImplementation(() => ({
    uploadFile: jest.fn(),
    deleteFile: jest.fn(),
  })),
}));
jest.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: jest.fn().mockImplementation(() => ({
        setCredentials: jest.fn(),
        on: jest.fn(),
      })),
    },
    youtube: jest.fn().mockReturnValue({
      commentThreads: {
        insert: jest.fn().mockResolvedValue({
          data: {
            id: "yt-thread-1",
            snippet: { topLevelComment: { id: "yt-comment-1" } },
          },
        }),
      },
    }),
  },
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;

describe("first comment platform capabilities and permissions", () => {
  it("distinguishes capable platforms from unsupported platforms", () => {
    for (const platform of FIRST_COMMENT_CAPABLE_PLATFORMS) {
      expect(isFirstCommentCapablePlatform(platform)).toBe(true);
      expect(getFirstCommentMaxLength(platform)).toBeGreaterThan(0);
    }

    expect(isFirstCommentCapablePlatform("twitter")).toBe(true);
    expect(isFirstCommentCapablePlatform("tiktok")).toBe(false);
    expect(isFirstCommentCapablePlatform("pinterest")).toBe(false);
    expect(isFirstCommentCapablePlatform("forem")).toBe(false);
    expect(getFirstCommentMaxLength("tiktok")).toBeUndefined();
  });

  it("allows default-scope platforms without extra scopes and checks opt-in scopes for Facebook, Instagram, and YouTube", () => {
    for (const platform of FIRST_COMMENT_DEFAULT_SCOPE_PLATFORMS) {
      expect(hasFirstCommentPermission(platform, null)).toBe(true);
      expect(hasFirstCommentPermission(platform)).toBe(true);
    }

    expect(hasFirstCommentPermission("facebook", "pages_manage_posts,pages_read_engagement")).toBe(false);
    expect(hasFirstCommentPermission("facebook", "pages_manage_posts,pages_manage_engagement")).toBe(true);

    expect(hasFirstCommentPermission("instagram", "instagram_business_basic,instagram_business_content_publish")).toBe(
      false,
    );
    expect(
      hasFirstCommentPermission(
        "instagram",
        "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments",
      ),
    ).toBe(true);
    expect(hasFirstCommentPermission("instagram", "instagram_basic,instagram_manage_comments")).toBe(true);

    expect(
      hasFirstCommentPermission(
        "youtube",
        "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
      ),
    ).toBe(false);
    expect(
      hasFirstCommentPermission(
        "youtube",
        "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl",
      ),
    ).toBe(true);

    expect(hasFirstCommentPermission("tiktok", "video.publish")).toBe(false);
    expect(hasFirstCommentPermission("pinterest", "pins:write")).toBe(false);
    expect(hasFirstCommentPermission("forem", null)).toBe(false);
  });

  it("validates FirstCommentSettingsSchema bounds", () => {
    expect(FirstCommentSettingsSchema.parse({ enabled: true, text: "More details", delayMinutes: 0 })).toEqual({
      enabled: true,
      text: "More details",
      delayMinutes: 0,
    });
    expect(FirstCommentSettingsSchema.safeParse({ enabled: true, text: "Hi", delayMinutes: -1 }).success).toBe(false);
    expect(FirstCommentSettingsSchema.safeParse({ enabled: true, text: "Hi", delayMinutes: 10_081 }).success).toBe(
      false,
    );
  });
});

describe("publisher.comment()", () => {
  let mockAxiosInstance: { post: jest.Mock; get: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosInstance = {
      post: jest.fn(),
      get: jest.fn(),
    };
    mockedAxios.create.mockReturnValue(mockAxiosInstance as unknown as ReturnType<typeof axios.create>);
  });

  it("rejects empty comment text", async () => {
    const publisher = new LinkedInPublisher({
      linkedin: { credentials: { accessToken: "tok", memberId: "member-1" } },
    });

    const result = await publisher.comment("   ", { postId: "urn:li:share:1" });
    expect(result.error).toBe(PostErrorType.INVALID_CONTENT);
  });

  it("rejects unsupported platforms cleanly", async () => {
    const tiktok = new TikTokPublisher({ tiktok: { credentials: { accessToken: "tok" } } });
    const pinterest = new PinterestPublisher({ pinterest: { credentials: { accessToken: "tok" } } });
    const forem = new ForemPublisher({ forem: { credentials: { instanceUrl: "https://dev.to", apiKey: "key" } } });

    await expect(tiktok.comment("Hello", { postId: "1" })).resolves.toMatchObject({
      error: PostErrorType.INVALID_CONTENT,
    });
    await expect(pinterest.comment("Hello", { postId: "1" })).resolves.toMatchObject({
      error: PostErrorType.INVALID_CONTENT,
    });
    await expect(forem.comment("Hello", { postId: "1" })).resolves.toMatchObject({
      error: PostErrorType.INVALID_CONTENT,
    });
  });

  it("posts LinkedIn comments via /v2/socialActions/{postUrn}/comments", async () => {
    mockAxiosInstance.post.mockResolvedValue({ data: { id: "urn:li:comment:(urn:li:share:42,99)" } });

    const publisher = new LinkedInPublisher({
      linkedin: { credentials: { accessToken: "tok", memberId: "member-1" } },
    });

    const result = await publisher.comment("Link in here!", { postId: "urn:li:share:42" });

    expect(result.error).toBe(PostErrorType.NO_ERROR);
    expect(result.id).toBe("urn:li:comment:(urn:li:share:42,99)");
    expect(mockAxiosInstance.post).toHaveBeenCalledWith("/socialActions/urn%3Ali%3Ashare%3A42/comments", {
      actor: "urn:li:person:member-1",
      object: "urn:li:share:42",
      message: { text: "Link in here!" },
    });
  });

  it("posts Facebook comments via /{postId}/comments", async () => {
    mockAxiosInstance.post.mockResolvedValue({ data: { id: "page_post_comment_1" } });

    const publisher = new FacebookPublisher({
      facebook: { credentials: { pageAccessToken: "fb-tok", pageId: "page-1" } },
    });

    const result = await publisher.comment("First comment!", { postId: "page-1_999" });

    expect(result.error).toBe(PostErrorType.NO_ERROR);
    expect(result.id).toBe("page_post_comment_1");
    expect(mockAxiosInstance.post).toHaveBeenCalledWith("/page-1_999/comments", {
      message: "First comment!",
      access_token: "fb-tok",
    });
  });

  it("posts Instagram comments via /{mediaId}/comments", async () => {
    mockAxiosInstance.post.mockResolvedValue({ data: { id: "ig-comment-1" } });

    const publisher = new InstagramPublisher({
      instagram: { credentials: { accessToken: "ig-tok", businessAccountId: "ig-user-1" } },
    });

    const result = await publisher.comment("Details below", { postId: "1790012345" });

    expect(result.error).toBe(PostErrorType.NO_ERROR);
    expect(result.id).toBe("ig-comment-1");
    expect(mockAxiosInstance.post).toHaveBeenCalledWith(
      "/1790012345/comments",
      "message=Details+below",
      expect.objectContaining({
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      }),
    );
  });

  it("posts YouTube top-level comments via commentThreads.insert", async () => {
    const publisher = new YouTubePublisher({
      youtube: {
        credentials: {
          accessToken: "yt-tok",
          refreshToken: "yt-ref",
          clientId: "cid",
          clientSecret: "csec",
        },
      },
    });

    const result = await publisher.comment("Check the links!", { postId: "dQw4w9WgXcQ" });

    expect(result.error).toBe(PostErrorType.NO_ERROR);
    expect(result.id).toBe("yt-comment-1");
    expect(result.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&lc=yt-comment-1");
  });

  it("delegates X, Threads, and Telegram first comments to reply posting", async () => {
    const x = new XPublisher({ x: { credentials: { accessToken: "x-tok" } } });
    const xPostSpy = jest
      .spyOn(x, "postContent")
      .mockResolvedValue({ id: "tweet-reply-1", error: PostErrorType.NO_ERROR });

    const xRes = await x.comment("X first comment", { postId: "tweet-root-1" });
    expect(xRes).toMatchObject({ id: "tweet-reply-1", error: PostErrorType.NO_ERROR });
    expect(xPostSpy).toHaveBeenCalledWith(
      { text: "X first comment" },
      expect.objectContaining({
        x: expect.objectContaining({ replyToId: "tweet-root-1" }),
      }),
    );

    const threads = new ThreadsPublisher({
      threads: { credentials: { accessToken: "th-tok", userId: "th-user" } },
    });
    const threadsPostSpy = jest
      .spyOn(threads, "postContent")
      .mockResolvedValue({ id: "threads-reply-1", error: PostErrorType.NO_ERROR });

    const thRes = await threads.comment("Threads first comment", { postId: "threads-root-1" });
    expect(thRes).toMatchObject({ id: "threads-reply-1", error: PostErrorType.NO_ERROR });
    expect(threadsPostSpy).toHaveBeenCalledWith(
      { text: "Threads first comment" },
      expect.objectContaining({
        threads: expect.objectContaining({ replyToId: "threads-root-1" }),
      }),
    );

    const telegram = new TelegramPublisher({
      telegram: { credentials: { botToken: "bot:tok" }, chatId: "@channel" },
    });
    const tgPostSpy = jest
      .spyOn(telegram, "postContent")
      .mockResolvedValue({ id: "43", error: PostErrorType.NO_ERROR });

    const tgRes = await telegram.comment("Telegram reply", { postId: "42" });
    expect(tgRes).toMatchObject({ id: "43", error: PostErrorType.NO_ERROR });
    expect(tgPostSpy).toHaveBeenCalledWith(
      { text: "Telegram reply" },
      expect.objectContaining({
        telegram: expect.objectContaining({ replyTo: "42" }),
      }),
    );
  });
});
