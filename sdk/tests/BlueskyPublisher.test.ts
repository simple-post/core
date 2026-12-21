import crypto from "node:crypto";
import fs from "node:fs";
import { Readable } from "node:stream";

import axios from "axios";

import { BlueskyPublisher } from "../src/publishers/bluesky";
import { prepareBlueskyCard } from "../src/publishers/bluesky/link-card";
import { BLUESKY_MAX_IMAGE_SIZE_BYTES, BLUESKY_MAX_VIDEO_SIZE_BYTES } from "../src/publishers/bluesky/validation";
import { PostError, PostErrorType } from "../src/types";
import * as mediaUtils from "../src/utils/media";

import type { Content } from "../src/types/post";

jest.mock("axios");
jest.mock("../src/publishers/bluesky/link-card");
jest.mock("fs", () => ({
  ...jest.requireActual("fs"),
  existsSync: jest.fn(),
  readFileSync: jest.fn(),
  statSync: jest.fn(),
  createReadStream: jest.fn(),
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;
const mockedFs = fs as jest.Mocked<typeof fs>;

describe("BlueskyPublisher", () => {
  afterEach(() => jest.restoreAllMocks());
  let publisher: BlueskyPublisher;
  let mockAxiosInstance: any;

  const makeOAuthPublisher = (credentials: Record<string, unknown> = {}) =>
    new BlueskyPublisher({
      bluesky: {
        credentials: {
          accessToken: "test_access_token",
          did: "did:plc:123",
          pdsUrl: "https://bsky.social",
          ...credentials,
        },
      },
    });

  beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(BlueskyPublisher.prototype, "validateReadiness").mockResolvedValue([]);

    mockAxiosInstance = {
      post: jest.fn(),
      get: jest.fn(),
    };
    mockedAxios.create.mockReturnValue(mockAxiosInstance);

    mockedFs.existsSync.mockReturnValue(true);
    mockedFs.readFileSync.mockReturnValue(Buffer.from("mock file"));
    mockedFs.statSync.mockReturnValue({ size: 1024 } as fs.Stats);
    mockedFs.createReadStream.mockImplementation(() => Readable.from([Buffer.from("video")]) as fs.ReadStream);

    publisher = makeOAuthPublisher();
  });

  describe("constructor", () => {
    it("should throw an error if credentials are missing", () => {
      expect(() => new BlueskyPublisher()).toThrow(PostError);
    });

    it("should throw if OAuth credentials are missing pdsUrl", () => {
      expect(
        () =>
          new BlueskyPublisher({
            bluesky: {
              credentials: {
                accessToken: "tok",
                did: "did:plc:123",
              } as never,
            },
          }),
      ).toThrow(PostError);
    });

    it("should accept app password credentials without pdsUrl", () => {
      expect(
        () =>
          new BlueskyPublisher({
            bluesky: {
              credentials: {
                identifier: "alice.bsky.social",
                appPassword: "abcd-efgh-ijkl-mnop",
              },
            },
          }),
      ).not.toThrow();
    });
  });

  describe("validation", () => {
    it("accepts one video without text and exposes shared video limits", () => {
      expect(
        BlueskyPublisher.validate({
          media: [
            {
              type: "video",
              url: "https://cdn.example.com/video.mp4",
              size: BLUESKY_MAX_VIDEO_SIZE_BYTES,
              durationSec: 600,
            },
          ],
        }).isValid,
      ).toBe(true);
      expect(BlueskyPublisher.getValidationRules()).toMatchObject({
        media: { maxVideos: 1, allowsMixed: false },
        video: { maxSizeBytes: BLUESKY_MAX_VIDEO_SIZE_BYTES, maxDurationSec: 600 },
      });
    });

    it.each([
      [
        [
          { type: "video", path: "a.mp4" },
          { type: "video", path: "b.mp4" },
        ],
        "too_many_videos",
      ],
      [
        [
          { type: "video", path: "a.mp4" },
          { type: "image", path: "b.jpg" },
        ],
        "mixed_media_not_supported",
      ],
      [[{ type: "video", path: "a.mp4", size: BLUESKY_MAX_VIDEO_SIZE_BYTES + 1 }], "video_too_large"],
      [[{ type: "video", path: "a.mp4", durationSec: 601 }], "video_too_long"],
    ])("rejects unsupported video input %j", (media, code) => {
      expect(BlueskyPublisher.validate({ media: media as Content["media"] }).errors).toContainEqual(
        expect.objectContaining({ code }),
      );
    });
    it("rejects images larger than Bluesky's blob limit", () => {
      const result = BlueskyPublisher.validate({
        text: "Oversized image",
        media: [{ type: "image", path: "./large.jpg", size: BLUESKY_MAX_IMAGE_SIZE_BYTES + 1 }],
      });

      expect(result).toMatchObject({
        isValid: false,
        errors: [
          {
            code: "image_too_large",
            field: "media[0]",
            limit: BLUESKY_MAX_IMAGE_SIZE_BYTES,
            actual: BLUESKY_MAX_IMAGE_SIZE_BYTES + 1,
          },
        ],
      });
    });

    it("allows images exactly at Bluesky's blob limit", () => {
      const result = BlueskyPublisher.validate({
        text: "Maximum-size image",
        media: [{ type: "image", path: "./max.jpg", size: BLUESKY_MAX_IMAGE_SIZE_BYTES }],
      });

      expect(result.isValid).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(BlueskyPublisher.getValidationRules().image?.maxSizeBytes).toBe(BLUESKY_MAX_IMAGE_SIZE_BYTES);
    });
  });

  describe("postContent", () => {
    it("adds clickable links to replies and falls back when card metadata is unavailable", async () => {
      mockAxiosInstance.post.mockResolvedValue({ data: { uri: "at://post", cid: "cid" } });
      const reply = { root: { uri: "at://root", cid: "root-cid" }, parent: { uri: "at://parent", cid: "parent-cid" } };
      await publisher.postContent(
        { text: "✨ https://example.com/path. #release" },
        {
          bluesky: {
            replyTo: reply,
            credentials: { accessToken: "test_access_token", did: "did:plc:123", pdsUrl: "https://bsky.social" },
          },
        },
      );
      const record = mockAxiosInstance.post.mock.calls[0][1].record;
      expect(record.reply).toEqual(reply);
      expect(record.facets[0].features[0]).toMatchObject({ uri: "https://example.com/path" });
      expect(record.embed).toBeUndefined();
    });

    it("creates a text link card without leaking thumbnail bytes into the post record", async () => {
      (prepareBlueskyCard as jest.Mock).mockResolvedValue({
        uri: "https://example.com",
        title: "Example",
        description: "Description",
      });
      mockAxiosInstance.post.mockResolvedValue({ data: { uri: "at://post", cid: "cid" } });
      await publisher.postContent({ text: "https://example.com" });
      expect(mockAxiosInstance.post.mock.calls[0][1].record.embed).toEqual({
        $type: "app.bsky.embed.external",
        external: { uri: "https://example.com", title: "Example", description: "Description" },
      });
    });

    it("preserves a quote instead of fetching an automatic link card", async () => {
      mockAxiosInstance.post.mockResolvedValue({ data: { uri: "at://post", cid: "cid" } });
      await publisher.postContent({ text: "https://example.com" }, undefined, {
        postId: "quoted",
        uri: "at://quoted",
        cid: "quote-cid",
      });
      expect(prepareBlueskyCard).not.toHaveBeenCalled();
      expect(mockAxiosInstance.post.mock.calls[0][1].record.embed.$type).toBe("app.bsky.embed.record");
      expect(mockAxiosInstance.post.mock.calls[0][1].record.facets).toHaveLength(1);
    });

    it("publishes a text-only card when thumbnail uploading fails", async () => {
      (prepareBlueskyCard as jest.Mock).mockResolvedValue({
        uri: "https://example.com",
        title: "Example",
        description: "Description",
        thumbnail: Buffer.from("image"),
      });
      mockAxiosInstance.post
        .mockRejectedValueOnce(new Error("Thumbnail unavailable"))
        .mockResolvedValueOnce({ data: { uri: "at://post", cid: "cid" } });
      const result = await publisher.postContent({ text: "https://example.com" });
      expect(result.error).toBe(PostErrorType.NO_ERROR);
      expect(mockAxiosInstance.post.mock.calls[1][1].record.embed.external).toEqual({
        uri: "https://example.com",
        title: "Example",
        description: "Description",
      });
    });

    it("should post text and image successfully", async () => {
      mockAxiosInstance.post
        .mockResolvedValueOnce({
          data: {
            blob: {
              $type: "blob",
              ref: { $link: "blob_ref" },
              mimeType: "image/jpeg",
              size: 1234,
            },
          },
        })
        .mockResolvedValueOnce({
          data: { uri: "at://did:plc:123/app.bsky.feed.post/abc" },
        });

      const content: Content = {
        text: "Hello Bluesky! https://example.com",
        media: [{ type: "image", path: "./test.jpg", altText: "Blue sky" }],
      };

      const result = await publisher.postContent(content);

      expect(result.error).toBe(PostErrorType.NO_ERROR);
      expect(result.id).toBe("at://did:plc:123/app.bsky.feed.post/abc");
      expect(mockAxiosInstance.post).toHaveBeenCalledTimes(2);
      expect(prepareBlueskyCard).not.toHaveBeenCalled();
      expect(mockAxiosInstance.post.mock.calls[1][1].record.embed.$type).toBe("app.bsky.embed.images");
      expect(mockAxiosInstance.post.mock.calls[1][1].record.facets).toHaveLength(1);
      expect(mockAxiosInstance.post.mock.calls[1][1].record.embed.images[0].alt).toBe("Blue sky");
    });

    it("should reject an oversized resolved image before uploading it", async () => {
      mockedFs.readFileSync.mockReturnValue(Buffer.alloc(BLUESKY_MAX_IMAGE_SIZE_BYTES + 1));

      let thrown: unknown;
      try {
        await publisher.postContent({
          text: "Oversized image",
          media: [{ type: "image", path: "./large.jpg" }],
        });
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(PostError);
      expect((thrown as PostError).errorType).toBe(PostErrorType.INVALID_CONTENT);
      expect((thrown as PostError).message).toContain("2,000,000 bytes");
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
    });

    it("should proactively refresh expired OAuth credentials before posting", async () => {
      const expiresAt = Math.floor(Date.now() / 1000) - 60;
      publisher = makeOAuthPublisher({
        accessToken: "expired_access_token",
        refreshToken: "refresh_token",
        expiresAt,
        tokenUrl: "https://bsky.social/oauth/token",
        clientId: "client_id",
      });

      mockedAxios.post.mockResolvedValueOnce({
        data: { access_token: "new_access_token", refresh_token: "new_refresh_token", expires_in: 3600 },
      });
      mockAxiosInstance.post.mockResolvedValueOnce({
        data: { uri: "at://did:plc:123/app.bsky.feed.post/refreshed" },
      });

      const result = await publisher.postContent({ text: "Hello after refresh" });

      expect(result.error).toBe(PostErrorType.NO_ERROR);
      expect(mockedAxios.post).toHaveBeenCalledWith(
        "https://bsky.social/oauth/token",
        expect.any(URLSearchParams),
        expect.objectContaining({
          headers: expect.objectContaining({ "Content-Type": "application/x-www-form-urlencoded" }),
        }),
      );
      expect(mockAxiosInstance.post.mock.calls[0][2].headers.Authorization).toBe("Bearer new_access_token");
      expect(result.extraData?.refreshedCredentials).toMatchObject({
        accessToken: "new_access_token",
        refreshToken: "new_refresh_token",
        expiresAt: expect.any(Number),
      });
    });

    it("should retry Bluesky OAuth refresh when the token endpoint returns a DPoP nonce challenge", async () => {
      const expiresAt = Math.floor(Date.now() / 1000) - 60;
      publisher = makeOAuthPublisher({
        accessToken: "expired_access_token",
        refreshToken: "refresh_token",
        expiresAt,
        tokenUrl: "https://bsky.social/oauth/token",
        clientId: "client_id",
      });

      mockedAxios.post
        .mockRejectedValueOnce({
          response: {
            status: 400,
            headers: { "dpop-nonce": "fresh_nonce" },
            data: { error: "use_dpop_nonce" },
          },
          message: "Request failed",
        })
        .mockResolvedValueOnce({
          data: { access_token: "new_access_token", refresh_token: "new_refresh_token", expires_in: 3600 },
        });
      mockAxiosInstance.post.mockResolvedValueOnce({
        data: { uri: "at://did:plc:123/app.bsky.feed.post/refreshed" },
      });

      const result = await publisher.postContent({ text: "Hello after nonce refresh" });

      expect(result.error).toBe(PostErrorType.NO_ERROR);
      expect(mockedAxios.post).toHaveBeenCalledTimes(2);
      expect(result.extraData?.refreshedCredentials).toMatchObject({
        accessToken: "new_access_token",
        refreshToken: "new_refresh_token",
        expiresAt: expect.any(Number),
      });
    });

    it("should refresh and retry when Bluesky rejects a stale token", async () => {
      publisher = makeOAuthPublisher({
        accessToken: "stale_access_token",
        refreshToken: "refresh_token",
        tokenUrl: "https://bsky.social/oauth/token",
        clientId: "client_id",
      });

      mockAxiosInstance.post
        .mockRejectedValueOnce({
          response: { status: 401, data: { error: "ExpiredToken", message: "Token has expired" } },
          message: "Request failed",
        })
        .mockResolvedValueOnce({
          data: { uri: "at://did:plc:123/app.bsky.feed.post/retried" },
        });
      mockedAxios.post.mockResolvedValueOnce({
        data: { access_token: "retry_access_token", refresh_token: "retry_refresh_token", expires_in: 3600 },
      });

      const result = await publisher.postContent({ text: "Hello after retry" });

      expect(result.error).toBe(PostErrorType.NO_ERROR);
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(mockAxiosInstance.post.mock.calls[0][2].headers.Authorization).toBe("Bearer stale_access_token");
      expect(mockAxiosInstance.post.mock.calls[1][2].headers.Authorization).toBe("Bearer retry_access_token");
      expect(result.extraData?.refreshedCredentials).toMatchObject({
        accessToken: "retry_access_token",
        refreshToken: "retry_refresh_token",
        expiresAt: expect.any(Number),
      });
    });

    it("should create a quote post with a record-with-media embed", async () => {
      mockAxiosInstance.post
        .mockResolvedValueOnce({
          data: {
            blob: {
              $type: "blob",
              ref: { $link: "blob_ref" },
              mimeType: "image/jpeg",
              size: 1234,
            },
          },
        })
        .mockResolvedValueOnce({
          data: { uri: "at://did:plc:123/app.bsky.feed.post/quote", cid: "quote-cid" },
        });

      const result = await publisher.quote(
        { text: "My take", media: [{ type: "image", path: "./test.jpg" }] },
        { postId: "source", uri: "at://did:plc:source/app.bsky.feed.post/source", cid: "source-cid" },
      );

      const createRecordBody = mockAxiosInstance.post.mock.calls[1][1];
      expect(createRecordBody.record.embed).toEqual({
        $type: "app.bsky.embed.recordWithMedia",
        record: {
          $type: "app.bsky.embed.record",
          record: { uri: "at://did:plc:source/app.bsky.feed.post/source", cid: "source-cid" },
        },
        media: expect.objectContaining({ $type: "app.bsky.embed.images" }),
      });
      expect(result).toMatchObject({ id: "at://did:plc:123/app.bsky.feed.post/quote", error: PostErrorType.NO_ERROR });
    });

    it("should reject a quote target without the Bluesky uri/cid pair", async () => {
      const result = await publisher.quote({ text: "My take" }, { postId: "source" });

      expect(result).toMatchObject({
        error: PostErrorType.INVALID_CONTENT,
        message: "Bluesky quotes require both uri and cid for the target post.",
      });
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
    });
  });

  describe("video publishing", () => {
    const blob = { $type: "blob", ref: { $link: "video-ref" }, mimeType: "video/mp4", size: 1024 };
    const session = {
      data: { didDoc: { service: [{ id: "#atproto_pds", serviceEndpoint: "https://actual-pds.bsky.network" }] } },
    };
    const video: Content = { media: [{ type: "video", path: "video.mp4", description: "A short demo" }] };

    beforeEach(() => {
      mockAxiosInstance.get.mockResolvedValueOnce(session).mockResolvedValue({ data: { token: "service-token" } });
      mockedAxios.get.mockResolvedValue({ data: { canUpload: true } });
      mockedAxios.post.mockResolvedValueOnce({
        data: { jobStatus: { jobId: "job", state: "JOB_STATE_COMPLETED", blob } },
      });
      mockAxiosInstance.post.mockResolvedValue({ data: { uri: "at://did:plc:123/app.bsky.feed.post/video" } });
    });

    it("uses the actual PDS audience and only sends the service token to the video host", async () => {
      const result = await publisher.postContent(video);
      expect(result.error).toBe(PostErrorType.NO_ERROR);
      expect(mockAxiosInstance.get).toHaveBeenLastCalledWith(
        "/xrpc/com.atproto.server.getServiceAuth",
        expect.objectContaining({
          params: {
            aud: "did:web:actual-pds.bsky.network",
            lxm: "com.atproto.repo.uploadBlob",
            exp: expect.any(Number),
          },
        }),
      );
      expect(mockedAxios.post).toHaveBeenCalledWith(
        "https://video.bsky.app/xrpc/app.bsky.video.uploadVideo",
        expect.any(Readable),
        expect.objectContaining({
          params: { did: "did:plc:123", name: "video.mp4" },
          headers: { Authorization: "Bearer service-token", "Content-Type": "video/mp4", "Content-Length": "1024" },
        }),
      );
      expect(mockAxiosInstance.post.mock.calls[0][1].record.embed).toEqual({
        $type: "app.bsky.embed.video",
        video: blob,
        alt: "A short demo",
      });
    });

    it("keeps video preparation failure conclusive without attempting to publish", async () => {
      mockedAxios.post.mockReset().mockResolvedValue({ data: {} });
      await expect(publisher.postContent(video)).rejects.toMatchObject({
        errorType: PostErrorType.PUBLISH_REJECTED,
        details: { stage: "video-processing" },
      });
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
    });

    it("keeps a createRecord transport failure uncertain after successful video processing", async () => {
      mockAxiosInstance.post.mockRejectedValue(new Error("Connection lost"));
      await expect(publisher.postContent(video)).rejects.toMatchObject({ errorType: PostErrorType.API_ERROR });
      expect(mockAxiosInstance.post).toHaveBeenCalledWith(
        "/xrpc/com.atproto.repo.createRecord",
        expect.any(Object),
        expect.any(Object),
      );
    });

    it("reports unverified email before uploading bytes or creating a post", async () => {
      mockedAxios.get.mockRejectedValueOnce({ response: { status: 401, data: { error: "unconfirmed_email" } } });
      await expect(publisher.postContent(video)).rejects.toMatchObject({
        errorType: PostErrorType.CREDENTIALS_ERROR,
        message: expect.stringContaining("Verify your Bluesky account email"),
      });
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
      expect(mockAxiosInstance.get).toHaveBeenLastCalledWith(
        "/xrpc/com.atproto.server.getServiceAuth",
        expect.objectContaining({
          params: expect.objectContaining({ aud: "did:web:video.bsky.app", lxm: "app.bsky.video.getUploadLimits" }),
        }),
      );
    });

    it("does not upload or publish when the video quota is unavailable", async () => {
      mockedAxios.get.mockResolvedValueOnce({ data: { canUpload: false } });
      await expect(publisher.postContent(video)).rejects.toMatchObject({ errorType: PostErrorType.INVALID_CONTENT });
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
    });

    it("preserves video embeds in quotes and replies", async () => {
      const ref = { uri: "at://source", cid: "source-cid" };
      await publisher.postContent(
        video,
        {
          bluesky: {
            replyTo: { root: ref, parent: ref },
            credentials: { accessToken: "token", did: "did:plc:123", pdsUrl: "https://bsky.social" },
          },
        },
        { postId: "source", ...ref },
      );
      expect(mockAxiosInstance.post.mock.calls[0][1].record).toMatchObject({
        reply: { root: ref, parent: ref },
        embed: {
          $type: "app.bsky.embed.recordWithMedia",
          record: { $type: "app.bsky.embed.record", record: ref },
          media: { $type: "app.bsky.embed.video", video: blob },
        },
      });
    });

    it("handles OAuth DPoP nonce challenges when obtaining video authorization", async () => {
      const keys = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      publisher = makeOAuthPublisher({
        dpopPrivateJwk: keys.privateKey.export({ format: "jwk" }),
        dpopPublicJwk: keys.publicKey.export({ format: "jwk" }),
      });
      mockAxiosInstance.get
        .mockReset()
        .mockResolvedValueOnce(session)
        .mockRejectedValueOnce({
          response: { data: { error: "use_dpop_nonce" }, headers: { "dpop-nonce": "video-nonce" } },
        })
        .mockResolvedValue({ data: { token: "service-token" } });
      await publisher.postContent(video);
      const headers = mockAxiosInstance.get.mock.calls[2][1].headers;
      expect(headers.Authorization).toBe("DPoP test_access_token");
      expect(JSON.parse(Buffer.from(headers.DPoP.split(".")[1], "base64url").toString())).toMatchObject({
        nonce: "video-nonce",
        htm: "GET",
        htu: "https://bsky.social/xrpc/com.atproto.server.getServiceAuth",
      });
    });

    it("refreshes an expired OAuth token during video authorization", async () => {
      publisher = makeOAuthPublisher({
        refreshToken: "refresh",
        tokenUrl: "https://bsky.social/oauth/token",
        clientId: "client",
      });
      mockAxiosInstance.get
        .mockReset()
        .mockRejectedValueOnce({ response: { status: 401, data: { error: "ExpiredToken" } } })
        .mockResolvedValueOnce(session)
        .mockResolvedValue({ data: { token: "service-token" } });
      mockedAxios.post
        .mockReset()
        .mockResolvedValueOnce({ data: { access_token: "refreshed", refresh_token: "new-refresh", expires_in: 3600 } })
        .mockResolvedValueOnce({ data: { jobStatus: { blob } } });
      const result = await publisher.postContent(video);
      expect(mockAxiosInstance.get.mock.calls[1][1].headers.Authorization).toBe("Bearer refreshed");
      expect(result.extraData?.refreshedCredentials).toMatchObject({ accessToken: "refreshed" });
    });

    it("publishes video using an app-password session", async () => {
      publisher = new BlueskyPublisher({
        bluesky: { credentials: { identifier: "alice.bsky.social", appPassword: "app-password" } },
      });
      mockAxiosInstance.post.mockResolvedValueOnce({
        data: { accessJwt: "app-token", refreshJwt: "refresh", did: "did:plc:app" },
      });
      await publisher.postContent(video);
      expect(mockAxiosInstance.get.mock.calls[0][1].headers.Authorization).toBe("Bearer app-token");
      expect(mockedAxios.post.mock.calls[0][2]?.params).toMatchObject({ did: "did:plc:app" });
    });

    it("does not create a post when processing fails", async () => {
      mockedAxios.post.mockReset().mockResolvedValueOnce({
        data: { jobStatus: { jobId: "job", state: "JOB_STATE_FAILED", message: "Unsupported codec" } },
      });
      await expect(publisher.postContent(video)).rejects.toThrow("Unsupported codec");
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
    });

    it.each([true, false])("cleans a downloaded video after publishing succeeds=%s", async (succeeds) => {
      const cleanup = jest.fn();
      jest
        .spyOn(mediaUtils, "resolveMediaPath")
        .mockResolvedValueOnce({ path: "downloaded.mp4", cleanup, isTemp: true });
      if (!succeeds) {
        mockedAxios.post
          .mockReset()
          .mockRejectedValueOnce({ response: { data: { error: "DailyUploadLimitExceeded" } } });
      }
      const promise = publisher.postContent({ media: [{ type: "video", url: "https://cdn.example.com/video.mp4" }] });
      await (succeeds
        ? expect(promise).resolves.toMatchObject({ error: PostErrorType.NO_ERROR })
        : expect(promise).rejects.toThrow("DailyUploadLimitExceeded"));
      expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it("fails before upload when the actual PDS is unavailable", async () => {
      mockAxiosInstance.get.mockReset().mockResolvedValueOnce({ data: {} });
      await expect(publisher.postContent(video)).rejects.toThrow("PDS endpoint");
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(mockAxiosInstance.post).not.toHaveBeenCalled();
    });
  });

  describe("app password mode", () => {
    const makeJwt = (expiresInSeconds: number): string => {
      const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
      const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expiresInSeconds })).toString(
        "base64url",
      );
      return `${header}.${payload}.sig`;
    };

    it("should create a session and post using identifier + appPassword", async () => {
      const accessJwt = makeJwt(3600);
      const refreshJwt = makeJwt(7 * 24 * 3600);

      mockAxiosInstance.post
        .mockResolvedValueOnce({
          data: { accessJwt, refreshJwt, did: "did:plc:abc", handle: "alice.bsky.social" },
        })
        .mockResolvedValueOnce({
          data: { uri: "at://did:plc:abc/app.bsky.feed.post/xyz" },
        });

      const appPwPublisher = new BlueskyPublisher({
        bluesky: {
          credentials: {
            identifier: "alice.bsky.social",
            appPassword: "abcd-efgh-ijkl-mnop",
          },
        },
      });

      const result = await appPwPublisher.postContent({ text: "Hi from app password" });

      expect(result.error).toBe(PostErrorType.NO_ERROR);
      expect(result.id).toBe("at://did:plc:abc/app.bsky.feed.post/xyz");

      const calls = mockAxiosInstance.post.mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls[0][0]).toBe("/xrpc/com.atproto.server.createSession");
      expect(calls[0][1]).toEqual({
        identifier: "alice.bsky.social",
        password: "abcd-efgh-ijkl-mnop",
      });
      expect(calls[1][0]).toBe("/xrpc/com.atproto.repo.createRecord");
      expect(calls[1][2].headers.Authorization).toBe(`Bearer ${accessJwt}`);
      expect(calls[1][2].headers.DPoP).toBeUndefined();
      expect(result.extraData?.refreshedCredentials).toBeUndefined();
    });

    it("should reuse the session across multiple posts within one publisher instance", async () => {
      const accessJwt = makeJwt(3600);
      const refreshJwt = makeJwt(7 * 24 * 3600);

      mockAxiosInstance.post
        .mockResolvedValueOnce({ data: { accessJwt, refreshJwt, did: "did:plc:abc" } })
        .mockResolvedValueOnce({ data: { uri: "at://did:plc:abc/app.bsky.feed.post/1" } })
        .mockResolvedValueOnce({ data: { uri: "at://did:plc:abc/app.bsky.feed.post/2" } });

      const appPwPublisher = new BlueskyPublisher({
        bluesky: {
          credentials: {
            identifier: "alice.bsky.social",
            appPassword: "abcd-efgh-ijkl-mnop",
          },
        },
      });

      await appPwPublisher.postContent({ text: "First" });
      await appPwPublisher.postContent({ text: "Second" });

      const calls = mockAxiosInstance.post.mock.calls;
      expect(calls).toHaveLength(3);
      expect(calls[0][0]).toBe("/xrpc/com.atproto.server.createSession");
      expect(calls[1][0]).toBe("/xrpc/com.atproto.repo.createRecord");
      expect(calls[2][0]).toBe("/xrpc/com.atproto.repo.createRecord");
    });

    it("should throw CREDENTIALS_ERROR when createSession fails", async () => {
      mockAxiosInstance.post.mockRejectedValueOnce({
        response: { status: 401, data: { error: "AuthenticationRequired", message: "Invalid identifier or password" } },
        message: "Request failed",
      });

      const appPwPublisher = new BlueskyPublisher({
        bluesky: {
          credentials: {
            identifier: "alice.bsky.social",
            appPassword: "wrong",
          },
        },
      });

      await expect(appPwPublisher.postContent({ text: "won't post" })).rejects.toMatchObject({
        errorType: PostErrorType.CREDENTIALS_ERROR,
      });
    });
  });
});

// Transport unit tests use synthetic paths. Real probes and the common send boundary
// are exercised in ValidationBoundary.test.ts and VideoInspection.test.ts.
jest.mock("../src/utils/post-media-validation", () => ({ validatePostMedia: async () => [] }));
beforeEach(() => jest.spyOn(BlueskyPublisher.prototype, "validateReadiness").mockResolvedValue([]));
