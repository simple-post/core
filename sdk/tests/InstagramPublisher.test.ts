import fs from "node:fs";

import axios from "axios";

import { InstagramPublisher } from "../src/publishers/instagram";
import { PostError, PostErrorType } from "../src/types";

import type { Content, PostOptionsWithCredentials } from "../src/types/post";

// Mock dependencies
jest.mock("axios");
jest.mock("fs");
jest.mock("../src/utils/s3", () => ({
  S3MediaUploader: jest.fn().mockImplementation(() => ({
    uploadFile: jest.fn(),
    deleteFile: jest.fn(),
  })),
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;
const mockedFs = fs as jest.Mocked<typeof fs>;

describe("InstagramPublisher", () => {
  let publisher: InstagramPublisher;
  let mockAxiosInstance: any;

  beforeEach(() => {
    // Reset all mocks before each test
    jest.clearAllMocks();

    // Set up environment variables
    process.env.INSTAGRAM_ACCESS_TOKEN = "test_access_token";
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = "test_business_account_id";

    // Create mock axios instance
    mockAxiosInstance = {
      post: jest.fn(),
      get: jest.fn(),
    };
    mockedAxios.create.mockReturnValue(mockAxiosInstance);

    // Mock fs
    mockedFs.existsSync.mockReturnValue(true);

    // Create a new publisher instance
    publisher = new InstagramPublisher({
      instagram: {
        credentials: {
          accessToken: "test_access_token",
          businessAccountId: "test_business_account_id",
        },
      },
    });
  });

  it("sets the sponsor-free label on the Facebook Graph Reel container", async () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        paidPartnership: true,
        credentials: { accessToken: "test", businessAccountId: "business", graphApi: "facebook" },
      },
    };
    const facebookPublisher = new InstagramPublisher(options);
    mockAxiosInstance.post
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: { id: "published" } });
    mockAxiosInstance.get
      .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
      .mockResolvedValueOnce({ data: { permalink: "https://www.instagram.com/reel/fixture/" } });

    await expect(
      facebookPublisher.postContent(
        {
          text: "Affiliate video",
          media: [{ type: "video", url: "https://example.invalid/reel.mp4" }],
        },
        options,
      ),
    ).resolves.toMatchObject({ id: "published" });
    expect(mockAxiosInstance.post.mock.calls[0][1]).toMatchObject({
      media_type: "REELS",
      is_paid_partnership: true,
    });
    expect(mockAxiosInstance.post.mock.calls[0][1]).not.toHaveProperty("branded_content_sponsor_ids");
  });

  it("publishes a photo Story with account tags and no feed-only fields", async () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        placement: "story",
        collaborators: ["@partner"],
        locationId: "12345",
        userTags: [{ username: "@friend", x: 0.2, y: 0.8 }],
        aiGenerated: true,
        credentials: { accessToken: "test", businessAccountId: "business", graphApi: "facebook" },
      },
    };
    const storyPublisher = new InstagramPublisher(options);
    mockAxiosInstance.post
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: { id: "story" } });
    mockAxiosInstance.get
      .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
      .mockResolvedValueOnce({ data: { permalink: "https://www.instagram.com/stories/brand/story/" } });

    await expect(
      storyPublisher.postContent(
        { text: "ignored", media: [{ type: "image", url: "https://example.invalid/photo.jpg" }] },
        options,
      ),
    ).rejects.toMatchObject({ errorType: PostErrorType.INVALID_CONTENT });

    const storyOptions: PostOptionsWithCredentials = {
      instagram: {
        placement: "story",
        userTags: [{ username: "@friend", x: 0.2, y: 0.8 }],
        aiGenerated: true,
        credentials: { accessToken: "test", businessAccountId: "business", graphApi: "facebook" },
      },
    };
    const cleanPublisher = new InstagramPublisher(storyOptions);
    await expect(
      cleanPublisher.postContent(
        { text: "ignored", media: [{ type: "image", url: "https://example.invalid/photo.jpg" }] },
        storyOptions,
      ),
    ).resolves.toMatchObject({ id: "story" });
    expect(mockAxiosInstance.post.mock.calls[0][1]).toMatchObject({
      media_type: "STORIES",
      image_url: "https://example.invalid/photo.jpg",
      user_tags: [{ username: "friend", x: 0.2, y: 0.8 }],
      is_ai_generated: true,
    });
    expect(mockAxiosInstance.post.mock.calls[0][1]).not.toHaveProperty("collaborators");
    expect(mockAxiosInstance.post.mock.calls[0][1]).not.toHaveProperty("caption");
  });

  it("sends feed photo collaborators, location, and tags on the image container", async () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        collaborators: ["@partner"],
        locationId: "9988",
        userTags: [{ username: "friend", x: 0.4, y: 0.6 }],
        credentials: { accessToken: "test", businessAccountId: "business" },
      },
    };
    const feedPublisher = new InstagramPublisher(options);
    mockAxiosInstance.post
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: { id: "published" } });
    mockAxiosInstance.get
      .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
      .mockResolvedValueOnce({ data: { permalink: "https://www.instagram.com/p/fixture/" } });

    await feedPublisher.postContent(
      { text: "Cafe", media: [{ type: "image", url: "https://example.invalid/cafe.jpg", altText: "Cafe" }] },
      options,
    );
    expect(mockAxiosInstance.post.mock.calls[0][1]).toMatchObject({
      image_url: "https://example.invalid/cafe.jpg",
      caption: "Cafe",
      alt_text: "Cafe",
      collaborators: ["partner"],
      location_id: "9988",
      user_tags: [{ username: "friend", x: 0.4, y: 0.6 }],
    });
  });

  it("rejects a labeled Reel with a direct Instagram connection before creating a container", async () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        paidPartnership: true,
        credentials: { accessToken: "test", businessAccountId: "business" },
      },
    };
    await expect(
      publisher.postContent(
        {
          text: "Affiliate video",
          media: [{ type: "video", url: "https://example.invalid/reel.mp4" }],
        },
        options,
      ),
    ).rejects.toMatchObject({ errorType: PostErrorType.INVALID_CONTENT });
    expect(mockAxiosInstance.post).not.toHaveBeenCalled();
  });

  it("bounds the token refresh request before any publishing operation", async () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        credentials: {
          accessToken: "test",
          businessAccountId: "business",
          expiresAt: Math.floor(Date.now() / 1000) + 60,
        },
      },
    };
    const expiring = new InstagramPublisher(options);
    mockedAxios.get.mockRejectedValueOnce(new Error("timeout"));
    await expect(expiring.postContent({ text: "hello" }, options)).rejects.toThrow(
      "Instagram access token has expired",
    );
    expect(mockedAxios.get).toHaveBeenCalledWith(expect.stringContaining("/refresh_access_token"), { timeout: 30_000 });
    expect(mockAxiosInstance.post).not.toHaveBeenCalled();
  });

  it.each(["media", "media_publish"])(
    "preserves revocation during %s without refresh retries or secret logging",
    async (stage) => {
      const error = {
        message: "request https://graph.instagram.com?access_token=DO_NOT_STORE",
        config: { headers: { Authorization: "Bearer DO_NOT_STORE" } },
        response: {
          status: 401,
          data: { error: { code: 190, error_subcode: 0, message: "The session has been invalidated." } },
        },
      };
      // Media inspection/readiness is covered separately; here the session is revoked after it succeeds.
      jest
        .spyOn(publisher as unknown as { validateBeforeSend(): Promise<void> }, "validateBeforeSend")
        .mockResolvedValue();
      const info = jest.spyOn(publisher.logger, "info");
      const logError = jest.spyOn(publisher.logger, "error");
      if (stage === "media_publish") {
        mockAxiosInstance.post.mockResolvedValueOnce({ data: { id: "container" } });
        mockAxiosInstance.get.mockResolvedValueOnce({ data: { status_code: "FINISHED" } });
      }
      mockAxiosInstance.post.mockRejectedValueOnce(error);
      const result = await publisher.post({
        text: "Photo",
        media: [{ type: "image", url: "https://example.invalid/photo.jpg" }],
      });
      expect(result).toMatchObject({
        error: PostErrorType.CREDENTIALS_ERROR,
        details: [
          expect.objectContaining({
            credentialRejection: { reason: "session_revoked", code: 190, status: 401, subcode: 0 },
          }),
        ],
      });
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(mockAxiosInstance.post).toHaveBeenCalledTimes(stage === "media" ? 1 : 2);
      expect(JSON.stringify({ result, info: info.mock.calls, errors: logError.mock.calls })).not.toContain(
        "DO_NOT_STORE",
      );
    },
  );

  it("retains permanent revocation returned by a proactive SDK token refresh", async () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        credentials: {
          accessToken: "old-session",
          businessAccountId: "business",
          expiresAt: Math.floor(Date.now() / 1000) + 60,
        },
      },
    };
    const expiring = new InstagramPublisher(options);
    const logError = jest.spyOn(expiring.logger, "error");
    mockedAxios.get.mockRejectedValueOnce({
      response: { status: 400, data: { error: { code: 190, error_subcode: 460 } } },
    });
    await expect(expiring.postContent({ text: "Photo" }, options)).rejects.toMatchObject({
      errorType: PostErrorType.CREDENTIALS_ERROR,
      details: [
        expect.objectContaining({
          credentialRejection: { reason: "session_revoked", code: 190, status: 400, subcode: 460 },
        }),
      ],
    });
    expect(logError).not.toHaveBeenCalled();
    expect(mockAxiosInstance.post).not.toHaveBeenCalled();
  });

  it("sanitizes a revoked response from the single retry after an ordinary 401", async () => {
    jest
      .spyOn(publisher as unknown as { validateBeforeSend(): Promise<void> }, "validateBeforeSend")
      .mockResolvedValue();
    const logError = jest.spyOn(publisher.logger, "error");
    mockAxiosInstance.defaults = { headers: { common: {} } };
    mockAxiosInstance.post.mockRejectedValueOnce({ response: { status: 401 } }).mockRejectedValueOnce({
      message: "request access_token=DO_NOT_STORE",
      response: { status: 401, data: { error: { code: 190, message: "The session has been invalidated." } } },
    });
    mockedAxios.get.mockResolvedValueOnce({ data: { access_token: "new-session", expires_in: 60 * 86_400 } });
    const result = await publisher.post({
      text: "Photo",
      media: [{ type: "image", url: "https://example.invalid/photo.jpg" }],
    });
    expect(result).toMatchObject({
      error: PostErrorType.CREDENTIALS_ERROR,
      details: [
        expect.objectContaining({
          credentialRejection: { reason: "session_revoked", code: 190, status: 401 },
        }),
      ],
    });
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    expect(mockAxiosInstance.post).toHaveBeenCalledTimes(2);
    expect(logError).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("DO_NOT_STORE");
  });

  it("stops waiting for an Instagram container that never finishes processing", async () => {
    jest.useFakeTimers();
    try {
      mockAxiosInstance.get.mockResolvedValue({ data: { status_code: "IN_PROGRESS" } });
      const pending = (publisher as unknown as { waitForMediaReady(id: string): Promise<void> }).waitForMediaReady(
        "container",
      );
      const assertion = expect(pending).rejects.toThrow("timed out");
      await jest.advanceTimersByTimeAsync(600_000);
      await assertion;
      // Each status read's HTTP timeout is capped at 30 seconds and never outlives the deadline.
      const reads = mockAxiosInstance.get.mock.calls;
      expect(reads[0]).toEqual(["/container?fields=status_code,status", { timeout: 30_000 }]);
      expect(reads.at(-1)[1]).toEqual({ timeout: 3000 });
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not read status again when token refresh exhausts the processing deadline", async () => {
    jest.useFakeTimers();
    try {
      mockAxiosInstance.defaults = { headers: { common: {} } };
      mockAxiosInstance.get.mockRejectedValueOnce({ response: { status: 401 } });
      mockedAxios.get.mockReset().mockImplementationOnce(async () => {
        jest.setSystemTime(Date.now() + 600_000);
        return { data: { access_token: "refreshed", expires_in: 3600 } };
      });
      const wait = (publisher as unknown as { waitForMediaReady(id: string): Promise<void> }).waitForMediaReady(
        "container",
      );
      await expect(wait).rejects.toMatchObject({ errorType: PostErrorType.PREPARATION_ERROR });
      expect(mockAxiosInstance.get).toHaveBeenCalledTimes(1);
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  describe("constructor", () => {
    it("should initialize with valid credentials", () => {
      expect(mockedAxios.create).toHaveBeenCalledWith({
        parseReviver: expect.any(Function),
        baseURL: "https://graph.instagram.com/v25.0",
        timeout: 30_000,
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer test_access_token",
        },
      });
    });

    it("should initialize with Facebook Graph settings when graphApi is facebook", () => {
      new InstagramPublisher({
        instagram: {
          credentials: {
            accessToken: "test_access_token",
            businessAccountId: "test_business_account_id",
            graphApi: "facebook",
          },
        },
      });

      expect(mockedAxios.create).toHaveBeenCalledWith({
        parseReviver: expect.any(Function),
        baseURL: "https://graph.facebook.com/v25.0",
        timeout: 30_000,
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        headers: {
          "Content-Type": "application/json",
        },
      });
    });

    it("should throw error if INSTAGRAM_ACCESS_TOKEN is not provided", () => {
      expect(() => new InstagramPublisher()).toThrow(
        new PostError(
          PostErrorType.CREDENTIALS_ERROR,
          "Instagram credentials are required in options.instagram.credentials",
        ),
      );
    });

    it("should throw error if INSTAGRAM_BUSINESS_ACCOUNT_ID is not provided", () => {
      expect(() => new InstagramPublisher()).toThrow(
        new PostError(
          PostErrorType.CREDENTIALS_ERROR,
          "Instagram credentials are required in options.instagram.credentials",
        ),
      );
    });
  });

  describe("postContent", () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        credentials: {
          accessToken: "test_access_token",
          businessAccountId: "test_business_account_id",
        },
      },
    };

    it("should post single image successfully", async () => {
      const content: Content = {
        text: "Single image post",
        media: [{ type: "image", path: "/path/to/image.jpg", altText: "Blue sky" }],
      };

      // Mock S3 upload
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock).mockResolvedValue("https://s3.example.com/media1.jpg");

      // Mock media container creation
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_id_123" } }) // createMediaObject
        .mockResolvedValueOnce({ data: { id: "post_id_456" } }); // publishMediaContainer

      // Mock waitForMediaReady, then permalink fetch
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/SHORTCODE_456/" } });

      const result = await publisher.postContent(content, options);

      expect(mockS3Uploader.uploadFile).toHaveBeenCalledWith("/path/to/image.jpg", expect.any(String));
      expect(mockAxiosInstance.post).toHaveBeenCalledWith(
        "/test_business_account_id/media",
        expect.objectContaining({
          image_url: "https://s3.example.com/media1.jpg",
          caption: "Single image post",
        }),
      );
      expect(result).toEqual({
        id: "post_id_456",
        url: "https://www.instagram.com/p/SHORTCODE_456/",
        error: PostErrorType.NO_ERROR,
      });
      expect(mockAxiosInstance.post.mock.calls[0][1].alt_text).toBe("Blue sky");
    });

    it("should attach access_token for Facebook Graph requests", async () => {
      const facebookPublisher = new InstagramPublisher({
        instagram: {
          credentials: {
            accessToken: "test_access_token",
            businessAccountId: "test_business_account_id",
            graphApi: "facebook",
          },
        },
      });

      const content: Content = {
        text: "Single image post",
        media: [{ type: "image", path: "/path/to/image.jpg" }],
      };

      const mockS3Uploader = facebookPublisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock).mockResolvedValue("https://s3.example.com/media1.jpg");

      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_id_123" } })
        .mockResolvedValueOnce({ data: { id: "post_id_456" } });
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/SHORTCODE_FB/" } });

      await facebookPublisher.postContent(content, options);

      expect(mockAxiosInstance.post).toHaveBeenCalledWith(
        "/test_business_account_id/media?access_token=test_access_token",
        expect.objectContaining({
          image_url: "https://s3.example.com/media1.jpg",
          caption: "Single image post",
          is_carousel_item: false,
        }),
      );
    });

    it("should post single video successfully", async () => {
      const content: Content = {
        text: "Single video post",
        media: [{ type: "video", path: "/path/to/video.mp4" }],
      };

      // Mock S3 upload
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock).mockResolvedValue("https://s3.example.com/video1.mp4");

      // Mock media container creation
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_id_789" } }) // createMediaObject
        .mockResolvedValueOnce({ data: { id: "post_id_012" } }); // publishMediaContainer

      // Mock waitForMediaReady, then permalink fetch
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/SHORTCODE_012/" } });

      const result = await publisher.postContent(content, options);

      expect(mockS3Uploader.uploadFile).toHaveBeenCalledWith("/path/to/video.mp4", expect.any(String));
      expect(mockAxiosInstance.post).toHaveBeenCalledWith(
        "/test_business_account_id/media",
        expect.objectContaining({
          media_type: "REELS",
          video_url: "https://s3.example.com/video1.mp4",
          caption: "Single video post",
        }),
      );
      expect(result).toEqual({
        id: "post_id_012",
        url: "https://www.instagram.com/p/SHORTCODE_012/",
        error: PostErrorType.NO_ERROR,
      });
    });

    it("places people on the selected carousel image and sends collaborator invitations once on the parent", async () => {
      mockAxiosInstance.post.mockResolvedValue({ data: { id: "item" } });
      mockAxiosInstance.get.mockResolvedValue({
        data: { status_code: "FINISHED", permalink: "https://www.instagram.com/p/ok/" },
      });
      await publisher.postContent(
        {
          media: [
            { type: "image", url: "https://media.example/1.jpg" },
            { type: "image", url: "https://media.example/2.jpg" },
          ],
        },
        {
          instagram: {
            ...options.instagram!,
            collaborators: ["alex"],
            instagramTags: [{ username: "sam", mediaIndex: 1, x: 0.1, y: 0.7 }],
          },
        },
      );
      const bodies = mockAxiosInstance.post.mock.calls.map((call: unknown[]) => call[1]);
      expect(bodies.map((body: Record<string, unknown>) => body.user_tags)).toEqual([
        undefined,
        [{ username: "sam", x: 0.1, y: 0.7 }],
        undefined,
        undefined,
      ]);
      expect(bodies.map((body: Record<string, unknown>) => body.collaborators)).toEqual([
        undefined,
        undefined,
        ["alex"],
        undefined,
      ]);
    });
    it("should post carousel with multiple images successfully", async () => {
      const content: Content = {
        text: "Carousel post",
        media: [
          { type: "image", path: "/path/to/image1.jpg" },
          { type: "image", path: "/path/to/image2.jpg" },
        ],
      };

      // Mock S3 uploads
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock)
        .mockResolvedValueOnce("https://s3.example.com/media1.jpg")
        .mockResolvedValueOnce("https://s3.example.com/media2.jpg");

      // Mock media container creation
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "item1_id" } }) // createMediaObject for first image
        .mockResolvedValueOnce({ data: { id: "item2_id" } }) // createMediaObject for second image
        .mockResolvedValueOnce({ data: { id: "carousel_id" } }) // createMediaContainer for carousel
        .mockResolvedValueOnce({ data: { id: "post_id_345" } }); // publishMediaContainer

      // Mock waitForMediaReady, then permalink fetch
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/SHORTCODE_345/" } });

      const result = await publisher.postContent(content, options);

      expect(mockS3Uploader.uploadFile).toHaveBeenCalledTimes(2);
      expect(mockAxiosInstance.post).toHaveBeenCalledWith(
        "/test_business_account_id/media",
        expect.objectContaining({
          media_type: "CAROUSEL",
          caption: "Carousel post",
          children: "item1_id,item2_id",
        }),
      );
      expect(result).toEqual({
        id: "post_id_345",
        url: "https://www.instagram.com/p/SHORTCODE_345/",
        error: PostErrorType.NO_ERROR,
      });
    });

    it.each(["story", "post"] as const)(
      "preserves unquoted Graph IDs through direct %s publication",
      async (placement) => {
        const reviver = mockedAxios.create.mock.calls[0][0]?.parseReviver;
        const container = JSON.parse('{"id":17900000000000001}', reviver);
        const published = JSON.parse('{"id":17900000000000003}', reviver);
        mockAxiosInstance.post.mockResolvedValueOnce({ data: container }).mockResolvedValueOnce({ data: published });
        mockAxiosInstance.get
          .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
          .mockResolvedValueOnce({ data: { permalink: "https://www.instagram.com/p/test/" } });
        const result = await publisher.postContent(
          { media: [{ type: "image", url: "https://cdn.example.com/image.jpg" }] },
          { instagram: { ...options.instagram!, placement } },
        );
        expect(mockAxiosInstance.get.mock.calls[0][0]).toBe("/17900000000000001?fields=status_code,status");
        expect(mockAxiosInstance.post).toHaveBeenLastCalledWith(
          "/test_business_account_id/media_publish",
          "creation_id=17900000000000001",
          { headers: { "Content-Type": "application/x-www-form-urlencoded" } },
        );
        expect(result.id).toBe("17900000000000003");
      },
    );

    it("lets a direct photo propagate before the first publish attempt", async () => {
      jest.useFakeTimers();
      try {
        mockAxiosInstance.post
          .mockResolvedValueOnce({ data: { id: "123" } })
          .mockResolvedValueOnce({ data: { id: "456" } });
        mockAxiosInstance.get
          .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
          .mockResolvedValueOnce({ data: { permalink: "https://www.instagram.com/p/test/" } });
        const publishing = publisher.postContent(
          { media: [{ type: "image", url: "https://cdn.example.com/photo.jpg" }] },
          options,
        );
        await jest.advanceTimersByTimeAsync(2999);
        expect(mockAxiosInstance.post).toHaveBeenCalledTimes(1);
        expect(mockAxiosInstance.post.mock.calls[0][1]).not.toHaveProperty("is_carousel_item");
        await jest.advanceTimersByTimeAsync(1);
        await expect(publishing).resolves.toMatchObject({ id: "456" });
      } finally {
        jest.useRealTimers();
      }
    });

    it("checks a missing container once and never replays a published write", async () => {
      mockAxiosInstance.post.mockResolvedValueOnce({ data: { id: "123" } }).mockRejectedValueOnce({
        response: { status: 400, data: { error: { code: 24, error_subcode: 2_207_006 } } },
      });
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValueOnce({ data: { status_code: "PUBLISHED" } });
      await expect(
        publisher.postContent({ media: [{ type: "image", url: "https://cdn.example.com/photo.jpg" }] }, options),
      ).rejects.toMatchObject({
        errorType: PostErrorType.API_ERROR,
        details: { statusCode: "PUBLISHED" },
        message: expect.stringContaining("was published"),
      });
      expect(mockAxiosInstance.post).toHaveBeenCalledTimes(2);
      expect(mockAxiosInstance.get).toHaveBeenLastCalledWith("/123?fields=status_code", expect.any(Object));
    });

    it("retries the same ready container when publishing reports that its media ID is not available", async () => {
      jest.useFakeTimers();
      const content: Content = {
        text: "Ready before propagation",
        media: [{ type: "image", url: "https://cdn.example.com/image.jpg" }],
      };
      const rejection = {
        response: {
          status: 400,
          data: { error: { code: 9007, error_subcode: 2_207_027, message: "Media ID is not available" } },
        },
      };
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_id_123" } })
        .mockRejectedValueOnce(rejection)
        .mockRejectedValueOnce(rejection)
        .mockRejectedValueOnce(rejection)
        .mockResolvedValueOnce({ data: { id: "post_id_456" } });
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/SHORTCODE_456/" } });

      try {
        const started = Date.now();
        const result = publisher.postContent(content, options);
        await jest.runAllTimersAsync();

        expect(await result).toMatchObject({ id: "post_id_456", error: PostErrorType.NO_ERROR });
        expect(Date.now() - started).toBe(38_000); // Includes direct image propagation before the first write.
        expect(mockAxiosInstance.post.mock.calls.filter(([url]: [string]) => url.endsWith("/media"))).toHaveLength(1);
        const publishes = mockAxiosInstance.post.mock.calls.filter(([url]: [string]) => url.endsWith("/media_publish"));
        expect(publishes).toHaveLength(4);
        for (const [, payload] of publishes) expect(payload).toBe("creation_id=container_id_123");
      } finally {
        jest.useRealTimers();
      }
    });

    it("returns a conclusive retryable rejection when media propagation retries are exhausted", async () => {
      jest.useFakeTimers();
      const content: Content = {
        text: "Still unavailable",
        media: [{ type: "image", url: "https://cdn.example.com/image.jpg" }],
      };
      mockAxiosInstance.post.mockResolvedValueOnce({ data: { id: "container_id_123" } }).mockRejectedValue({
        response: {
          status: 400,
          data: { error: { code: 9007, error_subcode: 2_207_027, message: "Media ID is not available" } },
        },
      });
      mockAxiosInstance.get.mockResolvedValueOnce({ data: { status_code: "FINISHED" } });

      try {
        const result = expect(publisher.postContent(content, options)).rejects.toMatchObject({
          errorType: PostErrorType.PUBLISH_REJECTED,
          message: expect.stringContaining("retry the failed Instagram target"),
        });
        await jest.runAllTimersAsync();
        await result;
        expect(mockAxiosInstance.post).toHaveBeenCalledTimes(5);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      { message: "timeout", code: "ECONNABORTED" },
      { response: { status: 500, data: { error: { code: 9007, error_subcode: 2_207_027 } } } },
      { response: { status: 503 } },
      { response: { status: 429, data: { error: { code: 4, is_transient: true } }, headers: { "retry-after": "1" } } },
      { response: { status: 400, data: { error: { code: 9007, error_subcode: 999 } } } },
      { response: { status: 400, data: { error: { code: 999, error_subcode: 2_207_027 } } } },
    ])("does not retry ambiguous or unrelated publish errors: %j", async (error) => {
      const content: Content = {
        text: "No duplicate",
        media: [{ type: "image", url: "https://cdn.example.com/image.jpg" }],
      };
      mockAxiosInstance.post.mockResolvedValueOnce({ data: { id: "container_id_123" } }).mockRejectedValueOnce(error);
      mockAxiosInstance.get.mockResolvedValueOnce({ data: { status_code: "FINISHED" } });

      await expect(publisher.postContent(content, options)).rejects.toMatchObject({
        errorType: PostErrorType.API_ERROR,
      });
      expect(mockAxiosInstance.post).toHaveBeenCalledTimes(2);
    });

    it.each([
      [400, 24, 2_207_006, "Instagram could not find the prepared media."],
      [500, 24, 2_207_006, "Failed to publish post: The requested resource does not exist"],
      [400, 24, 2_207_008, "Failed to publish post: The requested resource does not exist"],
      [400, 100, 2_207_006, "Failed to publish post: The requested resource does not exist"],
    ] as const)(
      "keeps missing-media outcomes uncertain without replaying %i/%i/%i",
      async (status, code, subcode, message) => {
        const error = { code, error_subcode: subcode, message: "The requested resource does not exist" };
        mockAxiosInstance.post
          .mockResolvedValueOnce({ data: { id: "container" } })
          .mockRejectedValueOnce({ response: { status, data: { error } } });
        mockAxiosInstance.get.mockResolvedValueOnce({ data: { status_code: "FINISHED" } });

        const photo: Content = { media: [{ type: "image", url: "https://cdn.example.com/image.jpg" }] };
        await expect(publisher.postContent(photo, options)).rejects.toMatchObject({
          errorType: PostErrorType.API_ERROR,
          message,
          details: { phase: "publish", containerId: "container", httpStatus: status, error },
        });
        expect(mockAxiosInstance.post).toHaveBeenCalledTimes(2);
        expect(mockAxiosInstance.post).toHaveBeenLastCalledWith(
          "/test_business_account_id/media_publish",
          "creation_id=container",
          expect.any(Object),
        );
      },
    );

    it("stops retrying if a propagation rejection is followed by an ambiguous failure", async () => {
      jest.useFakeTimers();
      const content: Content = {
        text: "No duplicate",
        media: [{ type: "image", url: "https://cdn.example.com/image.jpg" }],
      };
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_id_123" } })
        .mockRejectedValueOnce({
          response: { status: 400, data: { error: { code: 9007, error_subcode: 2_207_027 } } },
        })
        .mockRejectedValueOnce(new Error("Connection dropped after publish"));
      mockAxiosInstance.get.mockResolvedValueOnce({ data: { status_code: "FINISHED" } });

      try {
        const result = expect(publisher.postContent(content, options)).rejects.toMatchObject({
          errorType: PostErrorType.API_ERROR,
        });
        await jest.runAllTimersAsync();
        await result;
        expect(mockAxiosInstance.post).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });

    it("uses a VIDEO child container for a mixed image and video carousel", async () => {
      const content: Content = {
        text: "Mixed carousel post",
        media: [
          { type: "image", path: "/path/to/image.jpg" },
          { type: "video", path: "/path/to/video.mp4" },
        ],
      };

      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock)
        .mockResolvedValueOnce("https://s3.example.com/image.jpg")
        .mockResolvedValueOnce("https://s3.example.com/video.mp4");
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "image_item_id" } })
        .mockResolvedValueOnce({ data: { id: "video_item_id" } })
        .mockResolvedValueOnce({ data: { id: "mixed_carousel_id" } })
        .mockResolvedValueOnce({ data: { id: "mixed_post_id" } });
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/MIXED_SHORTCODE/" } });

      await publisher.postContent(content, options);

      expect(mockAxiosInstance.post).toHaveBeenNthCalledWith(
        2,
        "/test_business_account_id/media",
        expect.objectContaining({
          media_type: "VIDEO",
          video_url: "https://s3.example.com/video.mp4",
          is_carousel_item: true,
        }),
      );
    });

    it("should throw error for content without media", async () => {
      const content: Content = {
        text: "Text only post",
      };

      await expect(publisher.postContent(content, options)).rejects.toThrow(PostError);
      await expect(publisher.postContent(content, options)).rejects.toThrow("Instagram content validation failed");
    });

    it("should handle API errors during media creation", async () => {
      const content: Content = {
        text: "Will fail",
        media: [{ type: "image", path: "/path/to/image.jpg" }],
      };

      // Mock S3 upload
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock).mockResolvedValue("https://s3.example.com/media1.jpg");

      // Mock API error
      const apiError = {
        response: {
          data: {
            error: {
              message: "Invalid media URL",
            },
          },
        },
      };
      mockAxiosInstance.post.mockRejectedValue(apiError);

      // A rejected container request happens before media_publish, so it is a safe-to-retry preparation failure.
      await expect(publisher.postContent(content, options)).rejects.toMatchObject({
        errorType: PostErrorType.PREPARATION_ERROR,
        message: "Failed to create media object: Invalid media URL",
      });
      expect(mockAxiosInstance.post).toHaveBeenCalledTimes(1);
      expect(mockAxiosInstance.post.mock.calls[0][0]).toMatch(/\/media$/);
    });

    it("should handle media container status errors", async () => {
      const content: Content = {
        text: "Status error",
        media: [{ type: "image", path: "/path/to/image.jpg" }],
      };

      // Mock S3 upload
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock).mockResolvedValue("https://s3.example.com/media1.jpg");

      // Mock media container creation
      mockAxiosInstance.post.mockResolvedValue({ data: { id: "container_id_error" } });

      // Mock waitForMediaReady with error status
      mockAxiosInstance.get.mockResolvedValue({
        data: { status_code: "ERROR", status: "Media processing failed" },
      });

      await expect(publisher.postContent(content, options)).rejects.toMatchObject({
        errorType: PostErrorType.PREPARATION_ERROR,
        message: "Instagram media container container_id_error creation failed: Media processing failed",
        details: { phase: "processing", containerId: "container_id_error", statusCode: "ERROR" },
      });
      expect(mockAxiosInstance.get).toHaveBeenCalledTimes(1);
      expect(mockAxiosInstance.post).toHaveBeenCalledTimes(1);
    });

    it("should cleanup S3 files after posting", async () => {
      const content: Content = {
        text: "Cleanup test",
        media: [{ type: "image", path: "/path/to/image.jpg" }],
      };

      // Mock S3 upload
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock).mockResolvedValue("https://s3.example.com/media1.jpg");

      // Mock media container creation
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_id_cleanup" } })
        .mockResolvedValueOnce({ data: { id: "post_id_cleanup" } });

      // Mock waitForMediaReady, then permalink fetch
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/SHORTCODE_CLEANUP/" } });

      await publisher.postContent(content, options);

      // Verify cleanup was called
      expect(mockS3Uploader.deleteFile).toHaveBeenCalled();
    });
  });

  describe("video reliability", () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        credentials: {
          accessToken: "test_access_token",
          businessAccountId: "test_business_account_id",
        },
      },
    };
    const video: Content = {
      text: "Reel",
      media: [{ type: "video", url: "https://cdn.example.com/video.mp4" }],
    };
    const calls = (suffix: string) =>
      mockAxiosInstance.post.mock.calls.filter(([url]: [string]) => url.endsWith(suffix));

    it("retries a transient container creation failure and publishes exactly once", async () => {
      jest.useFakeTimers();
      mockAxiosInstance.post
        .mockRejectedValueOnce({ response: { status: 503 } })
        .mockRejectedValueOnce({ code: "ECONNRESET" })
        .mockResolvedValueOnce({ data: { id: "container_1" } })
        .mockResolvedValueOnce({ data: { id: "post_1" } });
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/ONE/" } });
      try {
        const started = Date.now();
        const result = publisher.postContent(video, options);
        await jest.runAllTimersAsync();
        expect(await result).toMatchObject({ id: "post_1", error: PostErrorType.NO_ERROR });
        expect(Date.now() - started).toBe(4000);
        expect(calls("/media")).toHaveLength(3);
        expect(calls("/media_publish")).toHaveLength(1);
        expect(calls("/media_publish")[0][1]).toBe("creation_id=container_1");
      } finally {
        jest.useRealTimers();
      }
    });

    it("re-reads the same container after a transient status failure without re-uploading", async () => {
      jest.useFakeTimers();
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock).mockResolvedValue("https://s3.example.com/video.mp4");
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_1" } })
        .mockResolvedValueOnce({ data: { id: "post_1" } });
      mockAxiosInstance.get
        .mockRejectedValueOnce({ code: "ECONNRESET" })
        .mockResolvedValueOnce({ data: { status_code: "IN_PROGRESS" } })
        .mockRejectedValueOnce({ response: { status: 502 } })
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/ONE/" } });
      try {
        const result = publisher.postContent({ text: "Reel", media: [{ type: "video", path: "/video.mp4" }] }, options);
        await jest.runAllTimersAsync();
        expect(await result).toMatchObject({ id: "post_1", error: PostErrorType.NO_ERROR });
        expect(mockS3Uploader.uploadFile).toHaveBeenCalledTimes(1);
        expect(calls("/media")).toHaveLength(1);
        expect(calls("/media_publish")).toHaveLength(1);
        const statusReads = mockAxiosInstance.get.mock.calls.filter(([url]: [string]) => url.includes("status_code"));
        expect(statusReads).toHaveLength(4);
        for (const [url] of statusReads) expect(url).toBe("/container_1?fields=status_code,status");
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      { status_code: "ERROR", status: "Media processing failed" },
      { status_code: "EXPIRED", status: "Container expired" },
    ])("fails fast on terminal processing state %j without publishing", async (data) => {
      mockAxiosInstance.post.mockResolvedValueOnce({ data: { id: "container_1" } });
      mockAxiosInstance.get.mockResolvedValue({ data });
      await expect(publisher.postContent(video, options)).rejects.toMatchObject({
        errorType: PostErrorType.PREPARATION_ERROR,
        details: { phase: "processing", containerId: "container_1", statusCode: data.status_code },
      });
      expect(mockAxiosInstance.get).toHaveBeenCalledTimes(1);
      expect(calls("/media_publish")).toHaveLength(0);
    });

    it("stops immediately on a permanent status failure with sanitized diagnostics", async () => {
      mockAxiosInstance.post.mockResolvedValueOnce({ data: { id: "container_1" } });
      mockAxiosInstance.get.mockRejectedValue({
        message: "request https://graph.instagram.com/v25.0/container_1?access_token=DO_NOT_STORE",
        config: { headers: { Authorization: "Bearer DO_NOT_STORE" } },
        request: { path: "/container_1" },
        response: {
          status: 400,
          data: { error: { code: 100, type: "GraphMethodException", message: "Unsupported get request." } },
        },
      });
      const result = await publisher.post(video, options);
      expect(result).toEqual({
        error: PostErrorType.PREPARATION_ERROR,
        message: "Failed to publish post: Unsupported get request.",
        details: {
          phase: "processing",
          containerId: "container_1",
          httpStatus: 400,
          error: { code: 100, type: "GraphMethodException", message: "Unsupported get request." },
        },
      });
      expect(JSON.stringify(result)).not.toMatch(/DO_NOT_STORE|Authorization|"config"|"request"|graph\.instagram/);
      expect(mockAxiosInstance.get).toHaveBeenCalledTimes(1);
      expect(calls("/media_publish")).toHaveLength(0);
    });

    it("preserves credential revocation reported while polling", async () => {
      mockAxiosInstance.post.mockResolvedValueOnce({ data: { id: "container_1" } });
      mockAxiosInstance.get.mockRejectedValue({
        response: { status: 401, data: { error: { code: 190, error_subcode: 460, message: "Session invalidated" } } },
      });
      await expect(publisher.postContent(video, options)).rejects.toMatchObject({
        errorType: PostErrorType.CREDENTIALS_ERROR,
      });
      expect(mockAxiosInstance.get).toHaveBeenCalledTimes(1);
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(calls("/media_publish")).toHaveLength(0);
    });

    it("bounds transient status retries instead of polling forever", async () => {
      jest.useFakeTimers();
      mockAxiosInstance.post.mockResolvedValueOnce({ data: { id: "container_1" } });
      mockAxiosInstance.get.mockRejectedValue({ response: { status: 503 } });
      try {
        const result = expect(publisher.postContent(video, options)).rejects.toMatchObject({
          errorType: PostErrorType.PREPARATION_ERROR,
          details: { phase: "processing", containerId: "container_1", httpStatus: 503 },
        });
        await jest.runAllTimersAsync();
        await result;
        expect(mockAxiosInstance.get).toHaveBeenCalledTimes(3);
        expect(calls("/media_publish")).toHaveLength(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it("caps the total number of preparation retries for a post", async () => {
      jest.useFakeTimers();
      const transient = { response: { status: 503 } };
      // Four children, each failing twice before succeeding, would need eight retries; the budget allows six.
      for (let child = 0; child < 4; child += 1) {
        mockAxiosInstance.post
          .mockRejectedValueOnce(transient)
          .mockRejectedValueOnce(transient)
          .mockResolvedValueOnce({ data: { id: `child_${child}` } });
      }
      try {
        const result = expect(
          publisher.postContent(
            {
              text: "Carousel",
              media: Array.from({ length: 4 }, (_, index) => ({
                type: "image" as const,
                url: `https://cdn.example.com/${index}.jpg`,
              })),
            },
            options,
          ),
        ).rejects.toMatchObject({ errorType: PostErrorType.PREPARATION_ERROR, details: { phase: "create_media" } });
        await jest.runAllTimersAsync();
        await result;
        // 3 children × 3 attempts, then the fourth child fails on its first attempt with no budget left.
        expect(calls("/media")).toHaveLength(10);
        expect(calls("/media_publish")).toHaveLength(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it("classifies a failed S3 staging upload as a retryable preparation error", async () => {
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock).mockRejectedValue(
        new PostError(PostErrorType.API_ERROR, "Error uploading file to S3: access denied", {
          name: "AccessDenied",
          $metadata: { httpStatusCode: 403 },
        }),
      );
      await expect(
        publisher.postContent({ text: "Reel", media: [{ type: "video", path: "/video.mp4" }] }, options),
      ).rejects.toMatchObject({
        errorType: PostErrorType.PREPARATION_ERROR,
        message: "Error uploading file to S3: access denied",
        details: { phase: "stage_media" },
      });
      expect(mockS3Uploader.uploadFile).toHaveBeenCalledTimes(1);
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
    });

    it("retries a transient S3 staging upload before creating the container", async () => {
      jest.useFakeTimers();
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock)
        .mockRejectedValueOnce(
          new PostError(PostErrorType.API_ERROR, "Error uploading file to S3: slow down", {
            name: "SlowDown",
            $metadata: { httpStatusCode: 503 },
          }),
        )
        .mockResolvedValueOnce("https://s3.example.com/video.mp4");
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_1" } })
        .mockResolvedValueOnce({ data: { id: "post_1" } });
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/ONE/" } });
      try {
        const result = publisher.postContent({ text: "Reel", media: [{ type: "video", path: "/video.mp4" }] }, options);
        await jest.runAllTimersAsync();
        expect(await result).toMatchObject({ id: "post_1", error: PostErrorType.NO_ERROR });
        const uploads = (mockS3Uploader.uploadFile as jest.Mock).mock.calls;
        expect(uploads).toHaveLength(2);
        expect(uploads[0]).toEqual(uploads[1]);
        expect(calls("/media")).toHaveLength(1);
        expect(calls("/media_publish")).toHaveLength(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it("identifies which media download timed out before publication", async () => {
      const error = { code: -2, error_subcode: 2_207_003, is_transient: false, message: "Timeout" };
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "first" } })
        .mockRejectedValueOnce({ response: { status: 400, data: { error } } });
      mockAxiosInstance.get.mockResolvedValue({ data: { status_code: "FINISHED" } });
      const result = await publisher.post(
        {
          media: [
            { type: "image", url: "https://cdn.example.com/one.jpg" },
            { type: "image", url: "https://cdn.example.com/two.jpg" },
          ],
        },
        options,
      );
      expect(result).toMatchObject({
        error: PostErrorType.PREPARATION_ERROR,
        message: expect.stringContaining("timed out downloading media item 2"),
        details: { phase: "create_media", mediaIndex: 1, httpStatus: 400, error },
      });
      expect(mockAxiosInstance.post).toHaveBeenCalledTimes(2);
    });

    it("sanitizes container creation diagnostics", async () => {
      mockAxiosInstance.post.mockRejectedValueOnce({
        message: "request https://graph.instagram.com/v25.0/media?access_token=DO_NOT_STORE failed",
        code: "ERR_BAD_REQUEST",
        config: { headers: { Authorization: "Bearer DO_NOT_STORE" }, data: "video_url=https://cdn.example.com" },
        request: { path: "/media" },
        response: {
          status: 400,
          data: {
            error: {
              code: 352,
              error_subcode: 2_207_026,
              type: "OAuthException",
              message: "Unsupported video format. See https://developers.facebook.com/docs/video for details.",
              fbtrace_id: "AbC-123",
              is_transient: false,
            },
          },
        },
      });
      const result = await publisher.post(video, options);
      expect(result).toEqual({
        error: PostErrorType.PREPARATION_ERROR,
        message: "Failed to create media object: Unsupported video format. See [redacted URL] for details.",
        details: {
          phase: "create_media",
          mediaIndex: 0,
          httpStatus: 400,
          networkCode: "ERR_BAD_REQUEST",
          error: {
            code: 352,
            error_subcode: 2_207_026,
            type: "OAuthException",
            message: "Unsupported video format. See [redacted URL] for details.",
            fbtrace_id: "AbC-123",
            is_transient: false,
          },
        },
      });
      expect(JSON.stringify(result)).not.toMatch(
        /DO_NOT_STORE|Authorization|"config"|"request"|cdn\.example|developers\.facebook/,
      );
      expect(mockAxiosInstance.post).toHaveBeenCalledTimes(1);
    });

    it("explains Instagram's suspected-spam subcode without retrying an uncertain publish", async () => {
      const providerError = {
        code: 4,
        error_subcode: 2_207_051,
        message: "Application request limit reached",
        is_transient: false,
      };
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_1" } })
        .mockRejectedValueOnce({ response: { status: 403, data: { error: providerError } } });
      mockAxiosInstance.get.mockResolvedValueOnce({ data: { status_code: "FINISHED" } });

      await expect(publisher.postContent(video, options)).rejects.toMatchObject({
        errorType: PostErrorType.API_ERROR,
        message: "Failed to publish post: Instagram flagged this publishing action as suspected spam.",
        details: { phase: "publish", containerId: "container_1", httpStatus: 403, error: providerError },
      });
      expect(calls("/media_publish")).toHaveLength(1);
    });

    it("keeps a transient failure of the final publish as an uncertain API error", async () => {
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_1" } })
        .mockRejectedValueOnce({ message: "timeout of 30000ms exceeded", code: "ECONNABORTED" });
      mockAxiosInstance.get.mockResolvedValueOnce({ data: { status_code: "FINISHED" } });
      await expect(publisher.postContent(video, options)).rejects.toMatchObject({
        errorType: PostErrorType.API_ERROR,
        details: { phase: "publish", containerId: "container_1", networkCode: "ECONNABORTED" },
      });
      expect(calls("/media_publish")).toHaveLength(1);
    });
  });

  describe("validate", () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        credentials: {
          accessToken: "test_access_token",
          businessAccountId: "test_business_account_id",
        },
      },
    };

    beforeEach(() => {
      publisher = new InstagramPublisher(options);
    });

    it("should reject when too many media items are provided", () => {
      const content: Content = {
        text: "Too many items",
        media: Array.from({ length: 12 }, (_, index) => ({
          type: "image" as const,
          path: `/path/${index}.jpg`,
        })),
      };

      const result = InstagramPublisher.validate(content);

      expect(result.warnings).toHaveLength(0);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].code).toBe("too_many_media");
    });

    it("should error when caption is too long", () => {
      const content: Content = {
        text: "a".repeat(2500),
        media: [{ type: "image", path: "/path/1.jpg" }],
      };

      const result = InstagramPublisher.validate(content);

      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0].code).toBe("caption_too_long");
    });
  });

  describe("post", () => {
    const options: PostOptionsWithCredentials = {
      instagram: {
        credentials: {
          accessToken: "test_access_token",
          businessAccountId: "test_business_account_id",
        },
      },
    };

    it("should post content successfully and return PostResult", async () => {
      const content: Content = {
        text: "Test post",
        media: [{ type: "image", path: "/path/to/image.jpg" }],
      };

      // Mock S3 upload
      const mockS3Uploader = publisher["s3MediaUploader"];
      (mockS3Uploader.uploadFile as jest.Mock).mockResolvedValue("https://s3.example.com/media1.jpg");

      // Mock media container creation
      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { id: "container_id_test" } })
        .mockResolvedValueOnce({ data: { id: "post_id_test" } });

      // Mock waitForMediaReady, then permalink fetch
      mockAxiosInstance.get
        .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
        .mockResolvedValue({ data: { permalink: "https://www.instagram.com/p/SHORTCODE_TEST/" } });

      const result = await publisher.post(content, options);

      expect(result).toEqual({
        id: "post_id_test",
        url: "https://www.instagram.com/p/SHORTCODE_TEST/",
        error: PostErrorType.NO_ERROR,
      });
    });

    it("should handle errors and return PostResult with error", async () => {
      const content: Content = {
        text: "Text only post",
      };

      const result = await publisher.post(content, options);

      expect(result).toEqual({
        error: PostErrorType.INVALID_CONTENT,
        message: "Instagram content validation failed",
        details: expect.anything(),
      });
    });
  });
});

// Transport unit tests use synthetic paths. Real probes and the common send boundary
// are exercised in ValidationBoundary.test.ts and VideoInspection.test.ts.
jest.mock("../src/utils/post-media-validation", () => ({ validatePostMedia: async () => [] }));
beforeEach(() => jest.spyOn(InstagramPublisher.prototype, "validateReadiness").mockResolvedValue([]));

it("publishes the same video as a Reel and a separate Story and returns both outcomes", async () => {
  const post = jest
    .fn()
    .mockResolvedValueOnce({ data: { id: "reel-container" } })
    .mockResolvedValueOnce({ data: { id: "reel" } })
    .mockResolvedValueOnce({ data: { id: "story-container" } })
    .mockRejectedValueOnce({ response: { status: 400, data: { error: { code: 100, message: "Story rejected" } } } });
  const get = jest
    .fn()
    .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
    .mockResolvedValueOnce({ data: { permalink: "https://www.instagram.com/reel/test/" } })
    .mockResolvedValueOnce({ data: { status_code: "FINISHED" } });
  mockedAxios.create.mockReturnValue({ post, get } as never);
  const publisher = new InstagramPublisher({
    instagram: { placement: "both", credentials: { accessToken: "test", businessAccountId: "account" } },
  });
  jest.spyOn(publisher as unknown as { validateBeforeSend(): Promise<void> }, "validateBeforeSend").mockResolvedValue();

  const result = await publisher.post({
    text: "Caption for the Reel",
    media: [{ type: "video", url: "https://example.com/video.mp4" }],
  });
  expect(post.mock.calls[0][1]).toMatchObject({ media_type: "REELS", caption: "Caption for the Reel" });
  expect(post.mock.calls[2][1]).toMatchObject({ media_type: "STORIES" });
  expect(post.mock.calls[2][1]).not.toHaveProperty("caption");
  expect(result).toMatchObject({
    error: PostErrorType.PUBLISH_REJECTED,
    placementResults: [
      { placement: "post", success: true, postId: "reel" },
      { placement: "story", success: false, error: PostErrorType.PUBLISH_REJECTED },
    ],
  });
});

describe("Paid Partnership label beyond single Reels", () => {
  const labeled = (placement?: "post" | "story" | "both"): PostOptionsWithCredentials => ({
    instagram: {
      ...(placement && { placement }),
      paidPartnership: true,
      credentials: { accessToken: "test", businessAccountId: "business", graphApi: "facebook" },
    },
  });

  it("labels a single photo", async () => {
    const post = jest
      .fn()
      .mockResolvedValueOnce({ data: { id: "photo-container" } })
      .mockResolvedValueOnce({ data: { id: "photo" } });
    const get = jest
      .fn()
      .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
      .mockResolvedValueOnce({ data: { permalink: "https://www.instagram.com/p/photo/" } });
    mockedAxios.create.mockReturnValue({ post, get } as never);
    const options = labeled();
    const publisher = new InstagramPublisher(options);

    await expect(
      publisher.postContent(
        { text: "Sponsored photo", media: [{ type: "image", url: "https://example.com/a.jpg" }] },
        options,
      ),
    ).resolves.toMatchObject({ id: "photo" });
    expect(post.mock.calls[0][1]).toMatchObject({ image_url: expect.any(String), is_paid_partnership: true });
  });

  it("labels a carousel on its parent container only", async () => {
    const post = jest
      .fn()
      .mockResolvedValueOnce({ data: { id: "child-1" } })
      .mockResolvedValueOnce({ data: { id: "child-2" } })
      .mockResolvedValueOnce({ data: { id: "carousel" } })
      .mockResolvedValueOnce({ data: { id: "published" } });
    const get = jest
      .fn()
      .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
      .mockResolvedValueOnce({ data: { permalink: "https://www.instagram.com/p/carousel/" } });
    mockedAxios.create.mockReturnValue({ post, get } as never);
    const options = labeled();
    const publisher = new InstagramPublisher(options);

    await expect(
      publisher.postContent(
        {
          text: "Sponsored carousel",
          media: [
            { type: "image", url: "https://example.com/a.jpg" },
            { type: "image", url: "https://example.com/b.jpg" },
          ],
        },
        options,
      ),
    ).resolves.toMatchObject({ id: "published" });
    expect(post.mock.calls[0][1]).not.toHaveProperty("is_paid_partnership");
    expect(post.mock.calls[1][1]).not.toHaveProperty("is_paid_partnership");
    expect(post.mock.calls[2][1]).toMatchObject({ media_type: "CAROUSEL", is_paid_partnership: true });
  });

  it("labels the Reel and publishes the Story of Reel and Story without the label", async () => {
    const post = jest
      .fn()
      .mockResolvedValueOnce({ data: { id: "reel-container" } })
      .mockResolvedValueOnce({ data: { id: "reel" } })
      .mockResolvedValueOnce({ data: { id: "story-container" } })
      .mockResolvedValueOnce({ data: { id: "story" } });
    const get = jest.fn().mockResolvedValue({
      data: { status_code: "FINISHED", permalink: "https://www.instagram.com/reel/test/" },
    });
    mockedAxios.create.mockReturnValue({ post, get } as never);
    const options = labeled("both");
    const publisher = new InstagramPublisher(options);
    const validate = jest
      .spyOn(publisher as unknown as { validateBeforeSend(): Promise<void> }, "validateBeforeSend")
      .mockResolvedValue();

    const result = await publisher.post(
      { text: "Sponsored video", media: [{ type: "video", url: "https://example.com/video.mp4" }] },
      options,
    );

    expect(post.mock.calls[0][1]).toMatchObject({ media_type: "REELS", is_paid_partnership: true });
    expect(post.mock.calls[2][1]).toMatchObject({ media_type: "STORIES" });
    expect(post.mock.calls[2][1]).not.toHaveProperty("is_paid_partnership");
    const storyOptions = (validate.mock.calls as unknown[][])[2][1] as PostOptionsWithCredentials;
    expect(storyOptions.instagram).toMatchObject({ placement: "story" });
    expect(storyOptions.instagram).not.toHaveProperty("paidPartnership");
    expect(result.placementResults).toEqual([
      expect.objectContaining({ placement: "post", success: true }),
      expect.objectContaining({ placement: "story", success: true }),
    ]);
  });
});
