import axios from "axios";

import { fetchThreadsAccountAnalytics, fetchThreadsPostAnalytics } from "./analytics";
import { THREADS_MAX_UNIQUE_LINKS, THREADS_VALIDATION_RULES } from "./validation";

import { PostError, PostErrorType } from "../../types";
import { THREADS_VIDEO_PROCESSING, type ThreadsVideoProcessing } from "../../types/threads-processing";
import { resolveMediaUrl } from "../../utils";
import { S3MediaUploader } from "../../utils/s3";
import { isTransientError, retryAfterMs, withTransientRetry } from "../../utils/transient-retry";
import { validateContentForPlatform } from "../../validation";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";
import type { CommentResult, PostResult, RepostResult } from "../../types";
import type {
  CommentTarget,
  PostOptions,
  Content,
  Media,
  PostOptionsWithCredentials,
  QuoteTarget,
  RepostTarget,
} from "../../types/post";
import type { PlatformValidationRules, ValidationResult } from "../../types/validation";
import type { AxiosInstance } from "axios";

const THREADS_API_VERSION = "v1.0";
const PROCESSING_POLL_INTERVAL = 2000;
const PROCESSING_DEADLINE_MS = 2 * 60_000;
const VIDEO_FAST_POLL_INTERVAL_MS = 30_000;
const VIDEO_FAST_POLL_WINDOW_MS = 2 * 60_000;
const VIDEO_POLL_INTERVAL_MS = 60_000;
const VIDEO_PROCESSING_DEADLINE_MS = 5 * VIDEO_POLL_INTERVAL_MS;
const SCHEDULED_VIDEO_PROCESSING_DEADLINE_MS = 30 * VIDEO_POLL_INTERVAL_MS;
const PROACTIVE_REFRESH_DAYS = 7;
// Retry only an explicit missing-container rejection, always using the same ID.
const PUBLISH_PROPAGATION_DELAYS = [5000, 10_000, 20_000];
// Container creation and status reads never publish, so repeating them cannot
// duplicate a post. The budget caps such retries per post across every stage.
const PREPARATION_RETRY_BUDGET = 6;

interface ThreadsAxiosErrorLike {
  response?: {
    status?: number;
    data?: {
      error?: {
        code?: number;
        error_subcode?: number;
        message?: string;
        type?: string;
      };
    };
  };
  message?: string;
}

interface ThreadsPublishContext {
  stage:
    | "verify_reply_target"
    | "resolve_user"
    | "resolve_media"
    | "create_child"
    | "wait_child"
    | "create_parent"
    | "wait_parent"
    | "publish";
  childIndex?: number;
  childContainerIds: string[];
  parentContainerId?: string;
}

// Keep diagnostic fields only, never Axios config/request objects or media URLs.
const DIAGNOSTIC_FIELDS = new Set([
  "error",
  "provider",
  "response",
  "data",
  "status",
  "error_message",
  "processingDeadlineAt",
  "nextCheckAt",
  "code",
  "error_subcode",
  "subcode",
  "message",
  "type",
  "error_user_title",
  "error_user_msg",
  "fbtrace_id",
  "traceId",
  "is_transient",
  "creationId",
  "httpStatus",
  "credentialRejection",
  "reason",
  "platform",
  "field",
  "severity",
]);

export class ThreadsPublisher extends Publisher {
  static readonly mediaRequirement = "url" as const;

  static getValidationRules(): PlatformValidationRules {
    return THREADS_VALIDATION_RULES;
  }

  private client: AxiosInstance;
  private userId: string;
  private accessToken: string;
  private expiresAt?: number;
  private s3MediaUploader: S3MediaUploader | null = null;
  private s3TempFileKeys: string[] = [];
  private refreshedCredentials?: { accessToken: string; expiresAt: number };
  private preparationRetriesLeft = PREPARATION_RETRY_BUDGET;

  constructor(options?: PostOptionsWithCredentials) {
    super("Threads", options, "threads");

    if (!options?.threads?.credentials) {
      throw new PostError(
        PostErrorType.CREDENTIALS_ERROR,
        "Threads credentials are required in options.threads.credentials",
      );
    }

    const { accessToken, userId, expiresAt } = options.threads.credentials;
    this.accessToken = accessToken;
    this.userId = userId;
    this.expiresAt = expiresAt;

    this.client = axios.create({
      baseURL: `https://graph.threads.net/${THREADS_API_VERSION}`,
      timeout: 30_000,
      headers: {
        "Content-Type": "application/json",
      },
    });
    // S3MediaUploader is lazily initialized only when media upload is needed
  }

  private isTokenExpiringSoon(): boolean {
    if (!this.expiresAt) return false;
    const now = Math.floor(Date.now() / 1000);
    const sevenDays = PROACTIVE_REFRESH_DAYS * 24 * 60 * 60;
    return now >= this.expiresAt - sevenDays;
  }

  private async refreshAccessToken(): Promise<void> {
    const currentToken = this.refreshedCredentials?.accessToken || this.accessToken;

    try {
      this.logger.info("Refreshing Threads access token...");

      const url = new URL("https://graph.threads.net/refresh_access_token");
      url.searchParams.set("grant_type", "th_refresh_token");
      url.searchParams.set("access_token", currentToken);

      const response = await axios.get<{ access_token: string; token_type: string; expires_in: number }>(
        url.toString(),
        { timeout: 30_000 },
      );
      const { access_token, expires_in } = response.data;
      const expiresAt = Math.floor(Date.now() / 1000) + expires_in;

      this.refreshedCredentials = { accessToken: access_token, expiresAt };
      this.accessToken = access_token;
      this.expiresAt = expiresAt;

      this.logger.info("Threads access token refreshed successfully");
    } catch (error: unknown) {
      this.throwIfCredentialRevoked(error);
      const err = error as { response?: { data?: { error?: { message?: string } } }; message?: string };
      this.logger.error(`Failed to refresh Threads token: ${err.message || error}`);
      throw new PostError(
        PostErrorType.CREDENTIALS_ERROR,
        "Threads access token has expired. Please reconnect your Threads account in account settings.",
        err.response?.data?.error?.message || err.message,
      );
    }
  }

  private async ensureValidToken(): Promise<void> {
    if (this.isTokenExpiringSoon()) {
      await this.refreshAccessToken();
    }
  }

  private isAuthError(error: unknown): boolean {
    const err = error as ThreadsAxiosErrorLike;
    const apiError = err.response?.data?.error;
    const message = `${apiError?.message ?? ""} ${err.message ?? ""}`.toLowerCase();

    return (
      err.response?.status === 401 ||
      apiError?.code === 190 ||
      message.includes("session has expired") ||
      message.includes("access token has expired") ||
      message.includes("error validating access token")
    );
  }

  private async withTokenRefresh<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      // Revoked sessions cannot be repaired by refreshing.
      this.throwIfCredentialRevoked(error);
      if (!this.isAuthError(error)) {
        throw error;
      }

      this.logger.warn("Threads API rejected the access token, attempting refresh...");
      await this.refreshAccessToken();
      return request().catch((retryError: unknown) => {
        this.throwIfCredentialRevoked(retryError);
        throw retryError;
      });
    }
  }

  private async cleanupS3Files(): Promise<void> {
    if (this.s3MediaUploader && this.s3TempFileKeys.length > 0) {
      await Promise.all(this.s3TempFileKeys.map((key) => this.s3MediaUploader!.deleteFile(key)));
    }
  }

  /**
   * Retry predicate for requests made strictly before threads_publish. Only
   * known transient transport/HTTP failures and Meta's explicit is_transient
   * flag qualify; PostErrors (credentials, validation) and ordinary provider
   * rejections never do. The shared per-post budget caps the total.
   */
  private retryPreparation(error: unknown): boolean {
    if (error instanceof PostError) return false;
    const providerError = (error as ThreadsAxiosErrorLike | undefined)?.response?.data?.error as
      | { is_transient?: unknown }
      | undefined;
    const transient = isTransientError(error) || providerError?.is_transient === true;
    if (!transient || this.preparationRetriesLeft <= 0) return false;
    this.preparationRetriesLeft -= 1;
    return true;
  }

  /**
   * Right after creation a container may not be queryable yet: Threads answers
   * the status read with its documented "requested resource does not exist"
   * rejection (code 24, subcode 4279009). That is a propagation delay for an ID
   * we just received, not a permanent failure, so the same container keeps
   * being polled until the processing deadline. Only the exact codes qualify;
   * a message-only 400 is a permanent rejection and is never polled again.
   */
  private isContainerNotVisibleYet(error: unknown): boolean {
    const err = error as ThreadsAxiosErrorLike;
    const providerError = err?.response?.data?.error;
    return err?.response?.status === 400 && providerError?.code === 24 && providerError.error_subcode === 4_279_009;
  }

  /**
   * Polls one container until Threads reports it FINISHED. Transient status
   * reads are repeated against the same container within the overall deadline;
   * permanent failures (auth, quota, invalid requests) propagate immediately,
   * and terminal processing states fail fast. Nothing is created again here.
   */
  private async waitForMediaReady(
    containerId: string,
    isVideo: boolean,
    processing?: { resume?: ThreadsVideoProcessing },
    inlineUntil = Date.now(),
  ): Promise<void> {
    const managed = isVideo ? processing : undefined;
    const resume = managed?.resume;
    const defaultWindowMs = isVideo ? VIDEO_PROCESSING_DEADLINE_MS : PROCESSING_DEADLINE_MS;
    const windowMs = managed ? SCHEDULED_VIDEO_PROCESSING_DEADLINE_MS : defaultWindowMs;
    const deadline = resume?.processingDeadlineAt ?? Date.now() + windowMs;
    const fastPollUntil = deadline - windowMs + VIDEO_FAST_POLL_WINDOW_MS;
    let status = resume?.status;
    let errorMessage: string | undefined;
    const pending = (nextCheckAt: number) =>
      new PostError(PostErrorType.PREPARATION_ERROR, "Threads is still processing the video.", {
        code: THREADS_VIDEO_PROCESSING,
        status,
        error_message: errorMessage,
        processingDeadlineAt: deadline,
        nextCheckAt,
      });
    if (resume && Date.now() < resume.nextCheckAt) throw pending(resume.nextCheckAt);

    // A scheduled continuation may run slightly after its requested time.
    // Give that final status read its own bounded request budget.
    do {
      const readStartedAt = Date.now();
      const readDeadline = managed ? readStartedAt + 30_000 : deadline;
      const videoInterval = readStartedAt < fastPollUntil ? VIDEO_FAST_POLL_INTERVAL_MS : VIDEO_POLL_INTERVAL_MS;
      const interval = isVideo ? videoInterval : PROCESSING_POLL_INTERVAL;
      let data: { status?: string; error_message?: string } | undefined;
      try {
        const response = await withTransientRetry(
          () =>
            this.withTokenRefresh(() => {
              const remaining = readDeadline - Date.now();
              if (remaining <= 0) {
                throw new PostError(PostErrorType.PREPARATION_ERROR, "Threads media processing timed out.");
              }
              return this.client.get<{ status?: string; error_message?: string }>(`/${containerId}`, {
                params: {
                  fields: "status,error_message",
                  access_token: this.accessToken,
                },
                timeout: Math.min(30_000, remaining),
              });
            }),
          { deadline: readDeadline, shouldRetry: (error) => this.retryPreparation(error) },
        );
        data = response.data;
        status = typeof data?.status === "string" ? data.status.slice(0, 100) : undefined;
        errorMessage = typeof data?.error_message === "string" ? data.error_message.slice(0, 250) : undefined;
      } catch (error: unknown) {
        if (this.isContainerNotVisibleYet(error)) {
          this.logger.warn(`Threads container ${containerId} is not queryable yet; polling again.`);
          status = "NOT_VISIBLE";
          errorMessage = undefined;
        } else {
          const nextCheckAt = Math.max(readStartedAt + interval, Date.now() + (retryAfterMs(error) ?? 0));
          if (!managed || !isTransientError(error) || nextCheckAt > deadline) throw error;
          status = "STATUS_UNAVAILABLE";
          throw pending(nextCheckAt);
        }
      }

      if (status === "FINISHED" || status === "READY") return;
      if (status === "PUBLISHED") {
        throw new PostError(
          PostErrorType.API_ERROR,
          "Threads reports that this container was already published. Check the Threads account before retrying.",
          { status },
        );
      }

      if (status === "ERROR" || status === "EXPIRED") {
        throw new PostError(
          PostErrorType.PREPARATION_ERROR,
          `Threads media container ${containerId} creation failed.${errorMessage ? ` ${errorMessage}` : ""}`,
          { status, error_message: errorMessage },
        );
      }
      if (Date.now() >= deadline) break;
      const nextCheckAt = Math.min(readStartedAt + interval, deadline);
      // The scheduler runs on a minute tick. Keep the early half-minute
      // checks in this call, then release the worker between later reads.
      if (managed && nextCheckAt > Math.min(fastPollUntil, inlineUntil)) throw pending(nextCheckAt);
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, nextCheckAt - Date.now())));
    } while (Date.now() < deadline);

    throw new PostError(PostErrorType.PREPARATION_ERROR, "Threads media processing timed out.", {
      status,
      error_message: errorMessage,
    });
  }

  /** Container creation is not publication; a lost response leaves at most an orphaned container that expires. */
  private async createContainer(threadsUserId: string, payload: Record<string, unknown>) {
    return withTransientRetry(
      () =>
        this.withTokenRefresh(() =>
          this.client.post(`/${threadsUserId}/threads`, {
            ...payload,
            access_token: this.accessToken,
          }),
        ),
      { shouldRetry: (error) => this.retryPreparation(error) },
    );
  }

  private async publishContainer(threadsUserId: string, creationId: string) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.withTokenRefresh(() =>
          this.client.post(`/${threadsUserId}/threads_publish`, {
            access_token: this.accessToken,
            creation_id: creationId,
          }),
        );
      } catch (error) {
        const err = error as ThreadsAxiosErrorLike;
        const providerError = err.response?.data?.error;
        // FINISHED can precede visibility to the publish endpoint. This exact
        // 400 rejects the request; timeouts, 5xx and other errors are ambiguous
        // and must never trigger another publish automatically.
        if (err.response?.status !== 400 || providerError?.code !== 24 || providerError.error_subcode !== 4_279_009) {
          throw error;
        }
        const delay = PUBLISH_PROPAGATION_DELAYS[attempt];
        if (delay === undefined) {
          throw new PostError(
            PostErrorType.PUBLISH_REJECTED,
            "Threads could not find the prepared post after waiting for it to become available. Please retry the failed Threads target.",
            { provider: err.response?.data, creationId, httpStatus: err.response?.status },
          );
        }
        this.logger.warn(`Threads container ${creationId} is not visible to publishing yet; retrying in ${delay}ms.`);
        await new Promise((resolve) => setTimeout(resolve, delay));
        // Do not create a replacement container or re-run the whole post.
      }
    }
  }

  static validate(content: Content, options?: PostOptions["threads"]): ValidationResult {
    return validateContentForPlatform("threads", content, { threads: options });
  }

  private getS3Uploader(): S3MediaUploader {
    if (!this.s3MediaUploader) {
      this.s3MediaUploader = new S3MediaUploader();
    }
    return this.s3MediaUploader;
  }

  /**
   * Resolves the Threads user ID from the /me endpoint.
   * The token exchange may return an ID that doesn't match what the publish API expects;
   * /me returns the correct app-scoped threads-user-id for the current token.
   */
  private async resolveUserId(): Promise<string> {
    const response = await this.withTokenRefresh(() =>
      this.client.get("/me", {
        params: { fields: "id", access_token: this.accessToken },
      }),
    );
    const id = response.data?.id;
    if (!id) {
      throw new PostError(PostErrorType.API_ERROR, "Threads /me did not return user id.", response.data);
    }
    return String(id);
  }

  private async resolveMedia(media: Media): Promise<{ type: "IMAGE" | "VIDEO"; url: string }> {
    const { url, uploadedKey } = await resolveMediaUrl(media, (filePath, key) =>
      this.getS3Uploader().uploadFile(filePath, key),
    );

    if (uploadedKey) {
      this.s3TempFileKeys.push(uploadedKey);
      this.logger.info("Media uploaded to S3 for Threads");
    } else {
      this.logger.info("Using provided media URL for Threads");
    }

    return {
      type: media.type === "video" ? "VIDEO" : "IMAGE",
      url,
    };
  }

  private sanitizeDiagnostic(value: unknown, depth = 0): unknown {
    if (depth > 8) return undefined;
    if (typeof value === "string") {
      return value
        .split(this.accessToken || "\0")
        .join("[redacted]")
        .replaceAll(/https?:\/\/[^\s<>"']+/gi, "[redacted URL]")
        .replaceAll(
          /((?:access[_-]?token|refresh[_-]?token|authorization|password|secret|api[_-]?key)\s*[=:]\s*)(?:Bearer\s+)?[^\s,;]+/gi,
          "$1[redacted]",
        );
    }
    if (value === null || typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value)) return value.map((item) => this.sanitizeDiagnostic(item, depth + 1));
    if (typeof value !== "object") return undefined;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => DIAGNOSTIC_FIELDS.has(key))
        .map(([key, item]) => [key, this.sanitizeDiagnostic(item, depth + 1)]),
    );
  }

  async postContent(
    content: Content,
    options?: PostOptionsWithCredentials,
    quoteTarget?: QuoteTarget,
  ): Promise<PostResult> {
    const replyToId = options?.threads?.replyToId;
    const validation = ThreadsPublisher.validate(content, options?.threads);
    if (!validation.isValid) {
      throw new PostError(PostErrorType.INVALID_CONTENT, "Threads content validation failed", validation);
    }
    for (const warning of validation.warnings) {
      this.logger.warn(warning.message);
    }

    await this.ensureValidToken();

    const media = content.media?.[0];
    const context: ThreadsPublishContext = { stage: "resolve_user", childContainerIds: [] };
    this.preparationRetriesLeft = PREPARATION_RETRY_BUDGET;

    try {
      // Scheduled posts and resumed uploads may have lost access since validation.
      // Never create or publish a container unless Meta confirms this exact parent.
      if (replyToId !== undefined) {
        context.stage = "verify_reply_target";
        const parent = await this.withTokenRefresh(() =>
          this.client.get(`/${replyToId}`, {
            params: { fields: "id", access_token: this.accessToken },
            maxRedirects: 0,
          }),
        );
        if (parent.data?.id !== replyToId) {
          throw new PostError(PostErrorType.INVALID_CONTENT, "Threads did not confirm the requested reply target.");
        }
        context.stage = "resolve_user";
      }

      // Resolve user ID from /me - the stored ID may not match what the publish API expects
      let threadsUserId: string;
      try {
        threadsUserId = await this.resolveUserId();
      } catch (resolveError) {
        if (resolveError instanceof PostError && resolveError.errorType === PostErrorType.CREDENTIALS_ERROR) {
          throw resolveError;
        }
        const errorMessage = resolveError instanceof Error ? resolveError.message : String(resolveError);
        this.logger.warn(`Threads /me failed, using stored userId (${this.userId}): ${errorMessage}`);
        threadsUserId = this.userId;
      }

      const processing = options?.threads?.videoProcessing;
      const resume = processing?.resume;
      // Bound the inline wait across the whole carousel, not per child.
      const inlineUntil = Date.now() + VIDEO_FAST_POLL_WINDOW_MS;
      const hasVideo = content.media?.some((item) => item.type === "video") ?? false;
      const children = context.childContainerIds;
      if (resume) children.push(...resume.childContainerIds);
      if (resume?.stage === "wait_child") {
        context.childIndex = children.length - 1;
        context.stage = "wait_child";
        await this.waitForMediaReady(children[context.childIndex], true, processing, inlineUntil);
        delete context.childIndex;
      }

      const basePayload: Record<string, unknown> = {
        access_token: this.accessToken,
      };

      if (content.text) {
        basePayload.text = content.text;
      }

      if (replyToId) {
        basePayload.reply_to_id = replyToId;
      }

      if (quoteTarget) {
        basePayload.quote_post_id = quoteTarget.postId;
      }

      if (resume?.stage !== "wait_parent" && (content.media?.length ?? 0) > 1) {
        for (const item of content.media!.slice(children.length)) {
          context.childIndex = children.length;
          context.stage = "resolve_media";
          const resolved = await this.resolveMedia(item);
          context.stage = "create_child";
          const child = await this.createContainer(threadsUserId, {
            media_type: resolved.type,
            is_carousel_item: true,
            ...(item.type === "image" && item.altText ? { alt_text: item.altText } : {}),
            ...(resolved.type === "IMAGE" ? { image_url: resolved.url } : { video_url: resolved.url }),
          });
          const childId = String(child.data?.id ?? "");
          if (!childId) {
            throw new PostError(PostErrorType.PREPARATION_ERROR, "Threads API did not return a carousel child id.");
          }
          children.push(childId);
          context.stage = "wait_child";
          await this.waitForMediaReady(childId, resolved.type === "VIDEO", processing && {}, inlineUntil);
        }
        delete context.childIndex;
        basePayload.media_type = "CAROUSEL";
        basePayload.children = children.join(",");
      } else if (resume?.stage !== "wait_parent" && media) {
        context.stage = "resolve_media";
        const resolvedMedia = await this.resolveMedia(media);
        basePayload.media_type = resolvedMedia.type;
        if (resolvedMedia.type === "IMAGE") {
          basePayload.image_url = resolvedMedia.url;
          if (media.type === "image" && media.altText) basePayload.alt_text = media.altText;
        } else {
          basePayload.video_url = resolvedMedia.url;
        }
      } else {
        // Text-only posts require media_type to be "TEXT"
        basePayload.media_type = "TEXT";
      }

      const resumedParent = resume?.stage === "wait_parent" ? resume.parentContainerId : undefined;
      let creationId = resumedParent;
      if (!creationId) {
        context.stage = "create_parent";
        const createResponse = await this.createContainer(threadsUserId, basePayload);
        creationId = String(createResponse.data?.id || createResponse.data?.creation_id || "");
        if (!creationId) {
          throw new PostError(PostErrorType.PREPARATION_ERROR, "Threads API did not return a creation id.");
        }
        this.logger.info(`Threads container created — creationId: ${creationId}, userId: ${threadsUserId}`);
      }

      // Threads recommends waiting until the container reports FINISHED before
      // publishing. Skipping this for text/image replies caused intermittent
      // "The requested resource does not exist" errors on threads_publish
      // because the container had not yet propagated server-side.
      context.parentContainerId = creationId;
      context.stage = "wait_parent";
      await this.waitForMediaReady(creationId, hasVideo, resumedParent ? processing : processing && {}, inlineUntil);

      context.stage = "publish";
      const publishResponse = await this.publishContainer(threadsUserId, creationId);

      const publishId = String(publishResponse.data?.id || publishResponse.data?.post_id || creationId);

      // Fetch the permalink. The GET also returns the canonical id; we use it
      // when available because it is the addressable Threads media id that
      // the API accepts for `reply_to_id` on subsequent replies.
      let canonicalId = publishId;
      let permalink: string | undefined;
      let parentPostId: string | undefined;
      try {
        const permalinkRes = await this.withTokenRefresh(() =>
          this.client.get(`/${publishId}`, {
            params: { fields: replyToId ? "id,permalink,replied_to" : "id,permalink", access_token: this.accessToken },
          }),
        );
        const parent = permalinkRes.data?.replied_to;
        const observed = parent?.id ?? parent;
        if (typeof observed === "string" && /^[1-9]\d*$/.test(observed)) parentPostId = observed;
        if (typeof permalinkRes.data?.id === "string" || typeof permalinkRes.data?.id === "number") {
          canonicalId = String(permalinkRes.data.id);
        }
        if (typeof permalinkRes.data?.permalink === "string") {
          permalink = permalinkRes.data.permalink;
        }
      } catch (permalinkError) {
        const err = permalinkError as { message?: string };
        this.logger.warn(`Failed to fetch Threads post metadata: ${err.message || String(permalinkError)}`);
      }

      this.logger.info(
        `Threads post IDs — creationId: ${creationId}, publishId: ${publishId}, canonicalId: ${canonicalId}`,
      );

      // Publishing has already succeeded. An inconclusive read must never trigger a second publish.
      let replyVerification: PostResult["replyVerification"] = "unverified";
      if (parentPostId) replyVerification = parentPostId === replyToId ? "verified" : "mismatch";
      return {
        ...(replyToId && {
          parentPostId,
          replyVerification,
          ...(replyVerification !== "verified" && {
            message:
              replyVerification === "mismatch"
                ? "Published, but Threads reported a different parent. Inspect the published post before taking further action. Do not retry."
                : "Published, but Threads did not confirm the parent. Inspect the published post before taking further action. Do not retry.",
          }),
        }),
        id: canonicalId,
        url: permalink,
        error: PostErrorType.NO_ERROR,
        ...(this.refreshedCredentials && {
          extraData: {
            refreshedCredentials: {
              accessToken: this.refreshedCredentials.accessToken,
              expiresAt: this.refreshedCredentials.expiresAt,
            },
          },
        }),
      };
    } catch (error: unknown) {
      let failure = error;
      if (!(failure instanceof PostError)) {
        try {
          this.throwIfCredentialRevoked(failure);
        } catch (credentialError) {
          failure = credentialError;
        }
      }
      const err = failure as ThreadsAxiosErrorLike;
      const originalDetails = failure instanceof PostError ? failure.details : err?.response?.data;
      const safeDetails = this.sanitizeDiagnostic(originalDetails);
      const diagnostics = {
        ...context,
        ...(typeof err?.response?.status === "number" && { httpStatus: err.response.status }),
      };
      // Preserve the provider's { error: { code, error_subcode } } shape so
      // downstream credential detection continues to see the original codes.
      const addContext = (details: unknown) => ({
        ...(details && typeof details === "object" ? details : { detail: details }),
        ...diagnostics,
      });
      const details = Array.isArray(safeDetails)
        ? safeDetails.map((item) => addContext(item))
        : addContext(safeDetails);
      const providerError = err?.response?.data?.error;
      let providerMessage = `Failed to post to Threads: ${providerError?.message || err?.message || "Unknown error"}`;
      if (providerError?.error_subcode === 4_279_111) {
        providerMessage = `Threads allows up to ${THREADS_MAX_UNIQUE_LINKS} unique links per post. Remove links or move them to a reply.`;
      } else if (
        providerError?.code === 1 &&
        providerError.error_subcode === 2_207_003 &&
        (context.stage === "create_child" || context.stage === "create_parent")
      ) {
        providerMessage =
          context.childIndex === undefined
            ? "Threads timed out downloading the media."
            : `Threads timed out downloading media item ${context.childIndex + 1}.`;
      }
      const message = failure instanceof PostError ? failure.message : providerMessage;
      // Until threads_publish has been sent nothing can have been published, so
      // an unclassified failure (including an API_ERROR wrapped by a helper such
      // as the S3 uploader) is a safe-to-retry preparation error. Conclusive
      // types (credentials, validation, rate limit, publish rejection) are kept.
      // Once the publish request is out, an unknown failure stays an uncertain API_ERROR.
      let errorType = failure instanceof PostError ? failure.errorType : PostErrorType.API_ERROR;
      const alreadyPublished = (safeDetails as { status?: string } | undefined)?.status === "PUBLISHED";
      if (errorType === PostErrorType.API_ERROR && context.stage !== "publish" && !alreadyPublished) {
        errorType = PostErrorType.PREPARATION_ERROR;
      }
      const enriched = new PostError(errorType, this.sanitizeDiagnostic(message) as string, details);
      if (!(failure instanceof PostError)) this.logger.error(enriched.message);
      throw enriched;
    } finally {
      await this.cleanupS3Files();
    }
  }

  async quoteContent(content: Content, target: QuoteTarget, options?: PostOptionsWithCredentials): Promise<PostResult> {
    return this.postContent(content, options, target);
  }

  async commentContent(
    text: string,
    target: CommentTarget,
    options?: PostOptionsWithCredentials,
  ): Promise<CommentResult> {
    return this.postContent(
      { text },
      {
        ...options,
        threads: {
          credentials: { accessToken: this.accessToken, userId: this.userId, expiresAt: this.expiresAt },
          ...options?.threads,
          replyToId: target.postId,
        },
      },
    );
  }

  async repostContent(target: RepostTarget): Promise<RepostResult> {
    await this.ensureValidToken();

    try {
      const response = await this.withTokenRefresh(() =>
        this.client.post(`/${target.postId}/repost`, undefined, {
          params: {
            access_token: this.accessToken,
          },
        }),
      );

      return {
        id: String(response.data?.id || target.postId),
        error: PostErrorType.NO_ERROR,
        ...(this.refreshedCredentials && {
          extraData: {
            refreshedCredentials: {
              accessToken: this.refreshedCredentials.accessToken,
              expiresAt: this.refreshedCredentials.expiresAt,
            },
          },
        }),
      };
    } catch (error: unknown) {
      if (error instanceof PostError) throw error;
      this.throwIfCredentialRevoked(error);
      const err = error as { response?: { data?: { error?: { message?: string } } }; message?: string };
      this.logger.error(error instanceof Error ? error : String(error));
      throw new PostError(
        PostErrorType.API_ERROR,
        `Failed to repost on Threads: ${err.response?.data?.error?.message || err.message || "Unknown error"}`,
        err.response?.data,
      );
    }
  }

  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<PostAnalytics[]> {
    return fetchThreadsPostAnalytics(
      this.client,
      this.refreshedCredentials?.accessToken ?? this.accessToken,
      targets,
      signal,
    );
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    return fetchThreadsAccountAnalytics(
      this.client,
      this.refreshedCredentials?.accessToken ?? this.accessToken,
      this.userId,
      signal,
    );
  }
}
