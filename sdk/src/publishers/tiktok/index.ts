import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

import axios from "axios";

import { fetchTikTokAccountAnalytics, fetchTikTokPostAnalytics } from "./analytics";
import { uploadInitError } from "./errors";
import { parseTikTokStatus } from "./status";
import { TIKTOK_MAX_PHOTO_SIZE, TIKTOK_MAX_VIDEO_SIZE, TIKTOK_VALIDATION_RULES, getTikTokPostText } from "./validation";

import { PostError, PostErrorType } from "../../types";
import { getContentType, S3MediaUploader, resolveMediaPath, TempFileManager } from "../../utils";
import { readinessFailure } from "../../utils/account-readiness";
import { inspectRemoteMedia } from "../../utils/media-inspection";
import { validateContentForPlatform } from "../../validation";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";
import type { PostResult } from "../../types";
import type { PostOptions, Content, Media, PostOptionsWithCredentials, TikTokPrivacyLevel } from "../../types/post";
import type { ValidationIssue, PlatformValidationRules, ValidationResult } from "../../types/validation";
import type { AxiosInstance } from "axios";

const UPLOAD_RETRY_DELAYS_MS = [1000, 3000];
const CHUNK_SIZE = 10 * 1024 * 1024; // 10MB chunks
// TikTok's Direct Post API returns a `publish_id` immediately, but the actual
// public video ID is only known once processing finishes. We poll the status
// endpoint until PUBLISH_COMPLETE so callers can link to the real video.
// Video processing can take 1–2 minutes for larger files, so we budget ~3 min.
const PUBLISH_STATUS_POLL_INTERVAL_MS = 3000;
const PUBLISH_STATUS_MAX_ATTEMPTS = 60; // ~3 minutes total

interface TikTokUploadInitResponse {
  data: {
    publish_id: string;
    upload_url: string;
  };
  error?: { code?: string };
}

// A discarded session or an upload that never sent its final chunk cannot publish.
// Keep this local so only proven incomplete uploads may start a fresh session.
class TikTokUploadRejected extends PostError {
  constructor(
    readonly status: number | undefined,
    readonly chunkIndex: number,
    readonly totalChunks: number,
    readonly retryable: boolean,
  ) {
    super(
      PostErrorType.PUBLISH_REJECTED,
      status === 403 || status === 404
        ? `TikTok upload session rejected (HTTP ${status}).`
        : "TikTok video upload stopped before the final chunk was sent. The video was not submitted for publishing.",
      { phase: "upload", httpStatus: status, chunkIndex, totalChunks },
    );
  }
}

interface TikTokPublishStatusResponse {
  data: {
    status: string;
    fail_reason?: string;
    publicaly_available_post_id?: Array<string | number>;
    publicly_available_post_id?: Array<string | number>;
  };
  error?: { code?: string; message?: string };
}

interface TikTokCreatorInfoResponse {
  data?: {
    creator_avatar_url?: string;
    creator_username?: string;
    creator_nickname?: string;
    privacy_level_options?: TikTokPrivacyLevel[];
    comment_disabled?: boolean;
    duet_disabled?: boolean;
    stitch_disabled?: boolean;
    max_video_post_duration_sec?: number;
  };
  error?: { code?: string; message?: string; log_id?: string; logid?: string };
}

type TikTokCreatorInfo = NonNullable<TikTokCreatorInfoResponse["data"]>;

export class TikTokPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;

  static getValidationRules(): PlatformValidationRules {
    return TIKTOK_VALIDATION_RULES;
  }

  private client: AxiosInstance;
  private creatorUsername?: string;
  private readonly beforeUploadInit?: () => Promise<void>;

  constructor(options?: PostOptionsWithCredentials) {
    super("TikTok", options, "tiktok");

    // Validate the credentials
    if (!options?.tiktok?.credentials) {
      throw new PostError(
        PostErrorType.CREDENTIALS_ERROR,
        "TikTok credentials are required in options.tiktok.credentials",
      );
    }

    const { accessToken } = options.tiktok.credentials;
    this.beforeUploadInit = options.tiktok.beforeUploadInit;

    // Create axios client with base configuration
    this.client = axios.create({
      baseURL: "https://open.tiktokapis.com",
      timeout: 60_000, // 60 seconds timeout for uploads
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        Authorization: `Bearer ${accessToken}`,
      },
    });
  }

  private static getFileSize(filePath: string): number {
    const stats = fs.statSync(filePath);
    return stats.size;
  }

  private static calculateChunks(fileSize: number): { chunkSize: number; totalChunks: number } {
    if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > TIKTOK_MAX_VIDEO_SIZE) {
      throw new PostError(PostErrorType.INVALID_CONTENT, "TikTok videos must contain data and cannot exceed 4 GB.");
    }
    // A single-chunk upload must declare the entire file size. Only use the
    // fixed chunk size when floor division produces at least two chunks.
    if (fileSize < 2 * CHUNK_SIZE) {
      return { chunkSize: fileSize, totalChunks: 1 };
    }

    // For larger files, use fixed chunk size
    const chunkSize = CHUNK_SIZE;
    // TikTok requires floor division: the final chunk absorbs trailing bytes.
    const totalChunks = Math.floor(fileSize / chunkSize);
    return { chunkSize, totalChunks };
  }

  private static validateVideoUploadInit(response: TikTokUploadInitResponse): TikTokUploadInitResponse {
    if (response?.error?.code && response.error.code !== "ok") {
      throw uploadInitError(response, 200);
    }
    if (!response?.data?.publish_id || !response.data.upload_url) {
      throw new PostError(PostErrorType.API_ERROR, "TikTok video upload initialization returned incomplete data.", {
        phase: "init",
      });
    }
    return response;
  }

  private async queryCreatorInfo(): Promise<TikTokCreatorInfo> {
    try {
      const response = await this.client.post<TikTokCreatorInfoResponse>("/v2/post/publish/creator_info/query/");
      const errorCode = response.data?.error?.code;
      if (errorCode && errorCode !== "ok") {
        throw uploadInitError(response.data, 200, "creator_info");
      }
      if (!response.data?.data) {
        throw uploadInitError(response.data, 200, "creator_info");
      }
      return response.data.data;
    } catch (error: unknown) {
      if (error instanceof PostError) throw error;
      const response = (error as { response?: { status?: number; data?: unknown } })?.response;
      throw uploadInitError(response?.data, response?.status, "creator_info");
    }
  }

  private resolvePrivacyLevel(options?: PostOptionsWithCredentials): TikTokPrivacyLevel | undefined {
    const privacyLevel = options?.tiktok?.privacyLevel;
    if (privacyLevel) {
      return privacyLevel;
    }

    return this.mapVisibilityToPrivacyLevel(options?.tiktok?.visibility);
  }

  private async validateDirectPostRequirements(
    media: Media,
    options?: PostOptionsWithCredentials,
  ): Promise<TikTokPrivacyLevel> {
    const creatorInfo = await this.queryCreatorInfo();
    this.creatorUsername = creatorInfo.creator_username;
    const privacyLevel = this.resolvePrivacyLevel(options);

    if (!privacyLevel) {
      throw new PostError(
        PostErrorType.INVALID_CONTENT,
        "TikTok Direct Post requires a manually selected privacy status from the creator info options.",
      );
    }

    const privacyOptions = creatorInfo.privacy_level_options ?? [];
    if (!privacyOptions.includes(privacyLevel)) {
      throw new PostError(
        PostErrorType.INVALID_CONTENT,
        `TikTok privacy status ${privacyLevel} is not available for this creator.`,
        { privacyLevel, privacyOptions },
      );
    }

    if (
      media.type === "video" &&
      typeof media.durationSec === "number" &&
      typeof creatorInfo.max_video_post_duration_sec === "number" &&
      media.durationSec > creatorInfo.max_video_post_duration_sec
    ) {
      throw new PostError(
        PostErrorType.INVALID_CONTENT,
        `TikTok video duration (${Math.ceil(media.durationSec)}s) exceeds this creator's ${creatorInfo.max_video_post_duration_sec}s limit.`,
        { durationSec: media.durationSec, maxVideoPostDurationSec: creatorInfo.max_video_post_duration_sec },
      );
    }

    if (options?.tiktok?.allowComment === true && creatorInfo.comment_disabled) {
      throw new PostError(PostErrorType.INVALID_CONTENT, "TikTok comments are disabled by this creator's settings.");
    }
    if (media.type === "video" && options?.tiktok?.allowDuet === true && creatorInfo.duet_disabled) {
      throw new PostError(PostErrorType.INVALID_CONTENT, "TikTok Duet is disabled by this creator's settings.");
    }
    if (media.type === "video" && options?.tiktok?.allowStitch === true && creatorInfo.stitch_disabled) {
      throw new PostError(PostErrorType.INVALID_CONTENT, "TikTok Stitch is disabled by this creator's settings.");
    }

    return privacyLevel;
  }

  private async initVideoUploadDirect(
    media: Media,
    resolvedPath: string,
    content: Content,
    privacyLevel: TikTokPrivacyLevel,
    options?: PostOptionsWithCredentials,
  ): Promise<TikTokUploadInitResponse> {
    const fileSize = TikTokPublisher.getFileSize(resolvedPath);
    const { chunkSize, totalChunks } = TikTokPublisher.calculateChunks(fileSize);

    try {
      // Use Direct Post API - includes post_info in the init request for immediate publishing
      // Priority: media.title > content.text for title
      // TikTok doesn't support separate description field, so combine title + description if both exist
      let title = "";
      if (options?.tiktok?.title !== undefined) {
        title = options.tiktok.title;
      } else if (media.type === "video") {
        if (media.title) {
          title = media.title;
          // If description is also provided, append it to the title (TikTok only has one text field)
          if (media.description) {
            title = `${media.title}\n\n${media.description}`;
          }
        } else {
          title = content.text || "";
        }
      } else {
        title = content.text || "";
      }

      await this.beforeUploadInit?.();
      const response = await this.client.post<TikTokUploadInitResponse>("/v2/post/publish/video/init/", {
        post_info: {
          title,
          privacy_level: privacyLevel,
          disable_comment: options?.tiktok?.allowComment !== true,
          disable_duet: options?.tiktok?.allowDuet !== true,
          disable_stitch: options?.tiktok?.allowStitch !== true,
          brand_content_toggle: options?.tiktok?.discloseBrandedContent === true,
          brand_organic_toggle: options?.tiktok?.discloseYourBrand === true,
        },
        source_info: {
          source: "FILE_UPLOAD",
          video_size: fileSize,
          chunk_size: chunkSize,
          total_chunk_count: totalChunks,
        },
      });

      return TikTokPublisher.validateVideoUploadInit(response.data);
    } catch (error: unknown) {
      if (error instanceof PostError) throw error;
      const response = (error as { response?: { status?: number; data?: unknown } })?.response;
      throw uploadInitError(response?.data, response?.status);
    }
  }

  private async initVideoUploadDraft(resolvedPath: string): Promise<TikTokUploadInitResponse> {
    const fileSize = TikTokPublisher.getFileSize(resolvedPath);
    const { chunkSize, totalChunks } = TikTokPublisher.calculateChunks(fileSize);

    try {
      await this.beforeUploadInit?.();
      const response = await this.client.post<TikTokUploadInitResponse>("/v2/post/publish/inbox/video/init/", {
        source_info: {
          source: "FILE_UPLOAD",
          video_size: fileSize,
          chunk_size: chunkSize,
          total_chunk_count: totalChunks,
        },
      });
      return TikTokPublisher.validateVideoUploadInit(response.data);
    } catch (error: unknown) {
      if (error instanceof PostError) throw error;
      const response = (error as { response?: { status?: number; data?: unknown } })?.response;
      throw uploadInitError(response?.data, response?.status);
    }
  }

  /** Stage all photos on our configured storage until TikTok finishes downloading them. */
  private async postPhotos(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const isDraft = options?.tiktok?.publishMode === "draft";
    const privacyLevel = isDraft ? undefined : await this.validateDirectPostRequirements(content.media![0], options);
    const photoUrls: string[] = [];
    const stagedKeys: string[] = [];
    let uploader: S3MediaUploader | undefined;
    let submitted = false;
    let terminalStatus: string | undefined;
    let initAccepted = false;
    try {
      for (const media of content.media!) {
        let url = media.url;
        // Stage paths ourselves even if prepareMedia supplied a temporary URL:
        // its generic cleanup can run before TikTok's asynchronous download finishes.
        if (media.path) {
          const size = TikTokPublisher.getFileSize(media.path);
          if (size > TIKTOK_MAX_PHOTO_SIZE)
            throw new PostError(PostErrorType.INVALID_CONTENT, "TikTok photos cannot exceed 20 MB.");
          if (!["image/jpeg", "image/webp"].includes(getContentType(media.path)))
            throw new PostError(PostErrorType.INVALID_CONTENT, "TikTok photos must be JPEG or WebP.");
          uploader ??= new S3MediaUploader();
          const key = `tiktok_${randomUUID()}${path.extname(media.path)}`;
          stagedKeys.push(key);
          url = await uploader.uploadFile(media.path, key);
        }
        if (!url || !url.startsWith("https://"))
          throw new PostError(
            PostErrorType.INVALID_CONTENT,
            "TikTok photos require public HTTPS URLs on a TikTok-verified domain or URL prefix. Configure S3_STORAGE_BASE_URL for local photos.",
          );
        // Reuse the bounded, DNS-pinned GET inspector: some valid media hosts
        // reject HEAD. TikTok requires a direct URL, so redirects stay disabled.
        const inspection = await inspectRemoteMedia(url, { maxRedirects: 0, includeBytes: !media.path });
        if (!["image/jpeg", "image/webp"].includes(inspection.contentType))
          throw new PostError(PostErrorType.INVALID_CONTENT, "TikTok photo URLs must serve JPEG or WebP images.");
        if (inspection.size > TIKTOK_MAX_PHOTO_SIZE)
          throw new PostError(PostErrorType.INVALID_CONTENT, "TikTok photos cannot exceed 20 MB.");
        // Always stage remote sources: arbitrary public hosts are not verified
        // for our TikTok app. Upload the exact bytes that passed inspection.
        if (!media.path) {
          if (!inspection.bytes) throw new PostError(PostErrorType.INVALID_CONTENT, "Photo bytes are unavailable.");
          uploader ??= new S3MediaUploader();
          const key = `tiktok_${randomUUID()}${inspection.contentType === "image/webp" ? ".webp" : ".jpg"}`;
          stagedKeys.push(key);
          url = await uploader.uploadStream(Readable.from([inspection.bytes]), key, inspection.contentType);
        }
        if (!url.startsWith("https://"))
          throw new PostError(PostErrorType.PREPARATION_ERROR, "TikTok storage must expose public HTTPS URLs.");
        photoUrls.push(url);
      }
      const text = getTikTokPostText(content, options?.tiktok);
      // A transport timeout may happen after TikTok accepted the request. Retain
      // staged media on ambiguous failures so its download is not interrupted.
      await this.beforeUploadInit?.();
      submitted = true;
      const response = await this.client.post<{
        data?: { publish_id?: string };
        error?: { code?: string; message?: string };
      }>("/v2/post/publish/content/init/", {
        media_type: "PHOTO",
        post_mode: isDraft ? "MEDIA_UPLOAD" : "DIRECT_POST",
        post_info: {
          ...text,
          ...(isDraft
            ? {}
            : {
                privacy_level: privacyLevel,
                disable_comment: options?.tiktok?.allowComment !== true,
                auto_add_music: options?.tiktok?.autoAddMusic === true,
                brand_content_toggle: options?.tiktok?.discloseBrandedContent === true,
                brand_organic_toggle: options?.tiktok?.discloseYourBrand === true,
              }),
        },
        source_info: {
          source: "PULL_FROM_URL",
          photo_images: photoUrls,
          photo_cover_index: options?.tiktok?.photoCoverIndex ?? 0,
        },
      });
      if (response.data.error?.code && response.data.error.code !== "ok") {
        submitted = false;
        throw uploadInitError(response.data, 200);
      }
      initAccepted = true;
      const publishId = response.data.data?.publish_id;
      if (!publishId) throw new PostError(PostErrorType.API_ERROR, "TikTok did not return a photo publish_id.");
      const postId = await this.pollPublishStatus(publishId, (status) => {
        terminalStatus = status;
      });
      let message: string | undefined;
      if (isDraft) {
        message =
          terminalStatus === "SEND_TO_USER_INBOX"
            ? "Uploaded to TikTok inbox. Open the TikTok notification to add music, edit, and publish manually."
            : "Upload submitted to TikTok. Once processing finishes, open the inbox notification to add music and publish manually.";
      } else if (terminalStatus !== "PUBLISH_COMPLETE") {
        message = "Submitted to TikTok; processing is still pending.";
      }
      return {
        id: postId ?? publishId,
        error: PostErrorType.NO_ERROR,
        url:
          !isDraft && postId && this.creatorUsername
            ? `https://www.tiktok.com/@${this.creatorUsername.replace(/^@/, "")}/photo/${postId}`
            : undefined,
        message,
        extraData: {
          platformData: {
            publishId,
            mediaType: "photo",
            publishMode: isDraft ? "draft" : "public",
            status: terminalStatus ?? "PROCESSING",
          },
        },
      };
    } catch (error) {
      if (error instanceof PostError) throw error;
      const err = error as {
        response?: { status?: number; data?: { error?: { code?: string; message?: string } } };
        message?: string;
      };
      if (submitted && !initAccepted) {
        const initError = uploadInitError(err.response?.data, err.response?.status);
        if (initError.errorType === PostErrorType.PUBLISH_REJECTED) submitted = false;
        throw initError;
      }
      const errorType = submitted ? PostErrorType.API_ERROR : PostErrorType.PREPARATION_ERROR;
      throw new PostError(
        errorType,
        `TikTok photo upload failed: ${err.response?.data?.error?.message || err.message || "Unknown error"}. Use public JPEG/WebP HTTPS URLs without redirects on a TikTok-verified domain or URL prefix.`,
        error,
      );
    } finally {
      if (uploader && (!submitted || terminalStatus)) {
        for (const key of stagedKeys) {
          try {
            await uploader.deleteFile(key);
          } catch {
            this.logger.warn("Could not remove a staged TikTok photo.");
          }
        }
      } else if (stagedKeys.length > 0) {
        this.logger.warn("Retaining staged TikTok photos while the asynchronous download may still be running.");
      }
    }
  }

  private async uploadFileChunks(uploadUrl: string, filePath: string): Promise<void> {
    const fileSize = TikTokPublisher.getFileSize(filePath);
    const { chunkSize, totalChunks } = TikTokPublisher.calculateChunks(fileSize);
    const fileStream = fs.createReadStream(filePath);
    const chunks: Buffer[] = [];

    // Read file into chunks
    for await (const chunk of fileStream) {
      chunks.push(chunk);
    }

    const buffer = Buffer.concat(chunks);
    let uploadedBytes = 0;

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const start = uploadedBytes;
      const end = chunkIndex === totalChunks - 1 ? fileSize - 1 : uploadedBytes + chunkSize - 1;
      const chunkData = buffer.subarray(start, end + 1);

      try {
        await axios.put(uploadUrl, chunkData, {
          headers: {
            "Content-Type": path.extname(filePath) === ".mp4" ? "video/mp4" : "image/jpeg",
            "Content-Length": chunkData.length.toString(),
            "Content-Range": `bytes ${start}-${end}/${fileSize}`,
          },
          timeout: 30_000,
        });

        uploadedBytes = end + 1;
        this.logger.info(`Uploaded ${uploadedBytes}/${fileSize} bytes`);
      } catch (error: unknown) {
        const status = (error as { response?: { status?: number } })?.response?.status;
        // Chunks are sequential: a failed non-final PUT prevents the final PUT
        // from ever being sent, even if TikTok accepted the failed request's bytes.
        // Restart from zero rather than guessing the old session's byte offset.
        // Once the final PUT is attempted, only an explicitly discarded session
        // (403 expired / 404 missing) is safe to restart.
        const sessionDiscarded = status === 403 || status === 404;
        if (sessionDiscarded || chunkIndex < totalChunks - 1) {
          const transient = status === undefined || status === 408 || (status >= 500 && status < 600);
          throw new TikTokUploadRejected(status, chunkIndex, totalChunks, sessionDiscarded || transient);
        }
        throw new PostError(PostErrorType.API_ERROR, "TikTok chunk upload outcome is uncertain.", {
          phase: "upload",
          httpStatus: status,
          chunkIndex,
          totalChunks,
        });
      }
    }
  }

  /**
   * Polls the TikTok publish status endpoint until the post is fully
   * published, returning the public-facing video ID once available.
   *
   * Direct Post initially returns only a `publish_id` (an internal job id).
   * The numeric video id required to build a `tiktok.com/@user/video/...`
   * URL is only emitted via this status endpoint once processing finishes.
   *
   * @returns the public post ID when status is PUBLISH_COMPLETE,
   *          or `undefined` if it can't be resolved within the budget.
   */
  private async pollPublishStatus(
    publishId: string,
    onTerminal?: (status: string) => void,
  ): Promise<string | undefined> {
    for (let attempt = 0; attempt < PUBLISH_STATUS_MAX_ATTEMPTS; attempt += 1) {
      try {
        const response = await this.client.post<TikTokPublishStatusResponse>(
          "/v2/post/publish/status/fetch/",
          { publish_id: publishId },
          { transformResponse: parseTikTokStatus },
        );

        if (response.data?.error?.code && response.data.error.code !== "ok") {
          throw new Error("TikTok status request rejected.");
        }
        const data = response.data?.data;
        const status = data?.status;
        this.logger.info(
          `TikTok publish status (attempt ${attempt + 1}/${PUBLISH_STATUS_MAX_ATTEMPTS}): ${status ?? "unknown"}`,
        );

        if (status && ["PUBLISH_COMPLETE", "SEND_TO_USER_INBOX", "FAILED"].includes(status)) onTerminal?.(status);

        if (status === "PUBLISH_COMPLETE") {
          // TikTok's API documents the field as `publicaly_available_post_id`
          // (note the typo), but accept the corrected form too in case it
          // ever changes.
          const publicIds = data?.publicaly_available_post_id ?? data?.publicly_available_post_id;
          const publicId = publicIds?.[0];
          if (publicId !== undefined && publicId !== null) {
            return String(publicId);
          }
          return undefined;
        }

        if (status === "FAILED") {
          const rawReason = data?.fail_reason;
          const reason =
            typeof rawReason === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(rawReason) ? rawReason : "unknown";
          const hint =
            reason === "picture_size_check_failed"
              ? " Resize photos to fit within 1080×1920 (portrait) or 1920×1080 (landscape), preserving their aspect ratio."
              : "";
          // FAILED is terminal: TikTok confirms that this publishing operation
          // did not complete. Transport/status-query errors remain uncertain.
          throw new PostError(PostErrorType.PUBLISH_REJECTED, `TikTok processing failed: ${reason}.${hint}`, {
            phase: "status",
            status,
            code: reason,
            publishId,
          });
        }

        // Inbox uploads finish when TikTok notifies the creator. There is
        // no public post ID until the creator finishes publishing in TikTok.
        if (status === "SEND_TO_USER_INBOX") {
          this.logger.info("TikTok post sent to user inbox; no public video id available yet");
          return undefined;
        }
      } catch (error) {
        if (error instanceof PostError) throw error;
        this.logger.warn(`TikTok publish status poll failed (attempt ${attempt + 1}).`);
      }

      await new Promise((resolve) => setTimeout(resolve, PUBLISH_STATUS_POLL_INTERVAL_MS));
    }

    this.logger.warn(
      `TikTok publish status did not reach PUBLISH_COMPLETE within ${PUBLISH_STATUS_MAX_ATTEMPTS} attempts`,
    );
    return undefined;
  }

  private mapVisibilityToPrivacyLevel(visibility?: string): TikTokPrivacyLevel | undefined {
    switch (visibility) {
      case "public": {
        return "PUBLIC_TO_EVERYONE";
      }
      case "friends": {
        return "MUTUAL_FOLLOW_FRIENDS";
      }
      case "private": {
        return "SELF_ONLY";
      }
      default: {
        return undefined;
      }
    }
  }

  private async uploadMedia(
    media: Media,
    resolvedPath: string,
    content: Content,
    options?: PostOptionsWithCredentials,
  ): Promise<string> {
    const isDraft = options?.tiktok?.publishMode === "draft";

    const privacyLevel = isDraft ? undefined : await this.validateDirectPostRequirements(media, options);

    for (let attempt = 0; ; attempt += 1) {
      // Initialization failures are never retried here. A discarded session or
      // transient failure before the final chunk permits a bounded fresh upload.
      const initResponse = isDraft
        ? await this.initVideoUploadDraft(resolvedPath)
        : await this.initVideoUploadDirect(media, resolvedPath, content, privacyLevel!, options);
      try {
        await this.uploadFileChunks(initResponse.data.upload_url, resolvedPath);
        return initResponse.data.publish_id;
      } catch (error) {
        const delay = UPLOAD_RETRY_DELAYS_MS[attempt];
        if (!(error instanceof TikTokUploadRejected) || !error.retryable || delay === undefined) throw error;
        this.logger.warn(
          `TikTok upload failed on chunk ${error.chunkIndex + 1}/${error.totalChunks} (${error.status === undefined ? "no HTTP response" : `HTTP ${error.status}`}); restarting upload (attempt ${attempt + 2}/${UPLOAD_RETRY_DELAYS_MS.length + 1}).`,
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  async validateReadiness(content: Content, options?: PostOptions): Promise<ValidationIssue[]> {
    try {
      if (options?.tiktok?.publishMode !== "draft" && content.media?.[0])
        await this.validateDirectPostRequirements(content.media[0], options as PostOptionsWithCredentials);
      return [];
    } catch (error) {
      return [readinessFailure("tiktok", error)];
    }
  }

  static validate(content: Content, options?: PostOptions["tiktok"]): ValidationResult {
    return validateContentForPlatform("tiktok", content, { tiktok: options });
  }

  async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    // Validate the content
    const validation = TikTokPublisher.validate(content, options?.tiktok);
    if (!validation.isValid) {
      throw new PostError(PostErrorType.INVALID_CONTENT, "TikTok content validation failed", validation);
    }
    for (const warning of validation.warnings) {
      this.logger.warn(warning.message);
    }

    if (content.media![0].type === "image") return this.postPhotos(content, options);

    const tempFileManager = new TempFileManager();

    try {
      // Video posts contain exactly one video (validated above).
      const media = content.media![0];

      // Resolve media path (download if URL)
      const { path: resolvedPath, cleanup, isTemp } = await resolveMediaPath(media);
      tempFileManager.add(cleanup);

      // Validate file size after download (for URLs)
      if (isTemp) {
        const fileSize = TikTokPublisher.getFileSize(resolvedPath);
        if (media.type === "video" && fileSize > TIKTOK_MAX_VIDEO_SIZE) {
          throw new PostError(
            PostErrorType.INVALID_CONTENT,
            `Video file size (${(fileSize / (1024 * 1024 * 1024)).toFixed(2)}GB) exceeds maximum allowed size of ${TIKTOK_MAX_VIDEO_SIZE / (1024 * 1024 * 1024)}GB.`,
          );
        }
      }

      // Upload the media - uses Direct Post API for immediate publishing or Upload API for drafts
      // Based on options.tiktok.publishMode: "draft" goes to inbox, otherwise publishes immediately
      const publishId = await this.uploadMedia(media, resolvedPath, content, options);
      const isDraft = options?.tiktok?.publishMode === "draft";

      // For direct posts, the publish_id is an internal job id — the actual
      // public video id (used in the post URL) is only available after
      // processing completes. Poll the status endpoint to resolve it.
      if (!isDraft) {
        let terminalStatus: string | undefined;
        const publicPostId = await this.pollPublishStatus(publishId, (status) => {
          terminalStatus = status;
        });
        if (terminalStatus !== "PUBLISH_COMPLETE") {
          throw new PostError(
            PostErrorType.API_ERROR,
            "TikTok publication has not been confirmed. Check its status before retrying.",
            {
              phase: "status",
              publishId,
            },
          );
        }
        return { id: publicPostId ?? publishId, error: PostErrorType.NO_ERROR };
      }

      return {
        id: publishId,
        error: PostErrorType.NO_ERROR,
        ...(isDraft
          ? {
              message: "Uploaded to TikTok inbox. Open the notification to edit and publish manually.",
              extraData: { platformData: { publishMode: "draft", mediaType: "video", publishId } },
            }
          : {}),
      };
    } catch (error: unknown) {
      if (error instanceof PostError) throw error;
      throw new PostError(PostErrorType.API_ERROR, "Failed to publish TikTok video.");
    } finally {
      await tempFileManager.cleanup();
    }
  }

  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<PostAnalytics[]> {
    return fetchTikTokPostAnalytics(this.client, targets, signal);
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    return fetchTikTokAccountAnalytics(this.client, signal);
  }
}
