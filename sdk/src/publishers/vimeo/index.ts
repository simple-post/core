import { VimeoError, vimeoRequest, verifyVimeoAccount, VIMEO_ID } from "./client";
import { uploadVimeoVideo } from "./upload";
import { VIMEO_VALIDATION_RULES, validateVimeoContent } from "./validation";

import { record, string } from "../../social/shared";
import { PostError, PostErrorType } from "../../types";
import { AnalyticsError, numericFields, postAnalyticsResult } from "../../utils/analytics";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";
import type { PostResult } from "../../types";
import type { Content, PostOptionsWithCredentials } from "../../types/post";
import type { ValidationIssue } from "../../types/validation";

function analyticsError(error: unknown): never {
  if (!(error instanceof VimeoError)) throw error;
  switch (error.code) {
    case "authentication": {
      throw new AnalyticsError("credentials_error", error.message);
    }
    case "permission_required": {
      throw new AnalyticsError("missing_permission", error.message);
    }
    case "not_found":
    case "rate_limited": {
      throw new AnalyticsError(error.code, error.message);
    }
    default: {
      throw new AnalyticsError("error", error.message);
    }
  }
}

export class VimeoPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  static readonly validate = validateVimeoContent;
  static getValidationRules() {
    return VIMEO_VALIDATION_RULES;
  }
  private readonly token: string;

  constructor(options?: PostOptionsWithCredentials) {
    super("Vimeo", options, "vimeo");
    const token = options?.vimeo?.credentials?.accessToken?.trim();
    if (!token) throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Vimeo requires an authenticated access token.");
    this.token = token;
  }

  async validateReadiness(): Promise<ValidationIssue[]> {
    try {
      await verifyVimeoAccount(this.token);
      return [];
    } catch (error) {
      return [
        {
          platform: "vimeo",
          field: "account",
          severity: "error",
          code: error instanceof VimeoError ? error.code : "account_readiness_unverified",
          message: error instanceof VimeoError ? error.message : "Could not check Vimeo permissions.",
        },
      ];
    }
  }

  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    try {
      return await uploadVimeoVideo(this.token, content, options?.vimeo);
    } catch (error) {
      if (!(error instanceof VimeoError)) throw error;
      switch (error.code) {
        case "authentication": {
          throw new PostError(PostErrorType.CREDENTIALS_ERROR, error.message);
        }
        case "rate_limited": {
          throw new PostError(PostErrorType.RATE_LIMIT_ERROR, error.message);
        }
        case "invalid_request":
        case "permission_required":
        case "not_found": {
          throw new PostError(PostErrorType.PUBLISH_REJECTED, error.message);
        }
        default: {
          throw new PostError(PostErrorType.API_ERROR, error.message);
        }
      }
    }
  }

  protected async fetchPostAnalytics(
    [{ postId }]: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<PostAnalytics[]> {
    if (!VIMEO_ID.test(postId)) throw new AnalyticsError("not_found", "Invalid Vimeo video ID.");
    const result = await vimeoRequest(
      this.token,
      `me/videos/${postId}?fields=uri,created_time,stats.plays,metadata.connections.likes.total,metadata.connections.comments.total,transcode.status,upload.status`,
      { signal },
    ).catch(analyticsError);
    if (result.uri !== `/videos/${postId}`) throw new AnalyticsError("error", "Vimeo did not return this video.");
    const states = new Set([record(result.transcode).status, record(result.upload).status]);
    if (states.has("error")) throw new AnalyticsError("error", "Vimeo could not process this video.");
    if (states.has("in_progress")) return [postAnalyticsResult("vimeo", postId, "pending")];
    const connections = record(record(result.metadata).connections);
    return [
      postAnalyticsResult("vimeo", postId, "ok", {
        publishedAt: string(result.created_time),
        metrics: numericFields({
          views: record(result.stats).plays,
          likes: record(connections.likes).total,
          comments: record(connections.comments).total,
        }),
      }),
    ];
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const result = await vimeoRequest(
      this.token,
      "me?fields=uri,metadata.connections.followers.total,metadata.connections.following.total,metadata.connections.videos.total",
      { signal },
    ).catch(analyticsError);
    if (!/^\/users\/[1-9]\d{0,18}$/u.test(string(result.uri) ?? ""))
      throw new AnalyticsError("error", "Vimeo did not return this account.");
    const connections = record(record(result.metadata).connections);
    return {
      platform: "vimeo",
      status: "ok",
      fetchedAt: new Date().toISOString(),
      metrics: numericFields({
        followers: record(connections.followers).total,
        following: record(connections.following).total,
        posts: record(connections.videos).total,
      }),
    };
  }
}
