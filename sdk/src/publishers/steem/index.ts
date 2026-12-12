import {
  readSteemAccount,
  sendSteemComment,
  steemContent,
  steemCredentials,
  SteemError,
  steemFollows,
  steemLink,
  steemTime,
  type SteemCredentials,
} from "./client";
import { STEEM_VALIDATION_RULES, steemArticle, validateSteemContent } from "./validation";

import { number, record } from "../../social/shared";
import { PostError, PostErrorType, type PostResult } from "../../types";
import { AnalyticsError, numericFields, postAnalyticsResult } from "../../utils/analytics";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";
import type { Content, PostOptionsWithCredentials } from "../../types/post";
import type { ValidationIssue } from "../../types/validation";

function analyticsError(error: unknown): never {
  const cause = error instanceof SteemError ? error : new SteemError("network");
  if (cause.code === "authentication") throw new AnalyticsError("credentials_error", cause.message);
  if (cause.code === "rate_limited") throw new AnalyticsError("rate_limited", cause.message);
  if (cause.code === "not_found" || cause.code === "invalid_request")
    throw new AnalyticsError("not_found", cause.message);
  throw new AnalyticsError("error", cause.message);
}

export class SteemPublisher extends Publisher {
  // "url" stages a temporary public copy and deletes it after publishing.
  // Steem needs the original stable link, validated by validateSteemContent.
  static readonly mediaRequirement = "either" as const;
  static readonly validate = validateSteemContent;
  static getValidationRules() {
    return STEEM_VALIDATION_RULES;
  }
  readonly #auth: SteemCredentials;

  constructor(options?: PostOptionsWithCredentials) {
    const { credentials, ...settings } = options?.steem ?? {};
    super("Steem", { common: options?.common, steem: settings }, "steem");
    try {
      this.#auth = steemCredentials(credentials);
    } catch {
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, new SteemError("authentication").message);
    }
  }
  async validateReadiness(): Promise<ValidationIssue[]> {
    try {
      const account = await readSteemAccount(this.#auth);
      const lastRoot = Date.parse(steemTime(account.last_root_post) ?? "");
      if (lastRoot + 300_000 >= Date.now()) throw new SteemError("rate_limited");
      return [];
    } catch (error) {
      const cause = error instanceof SteemError ? error : new SteemError("network");
      return [{ platform: "steem", field: "account", code: cause.code, severity: "error", message: cause.message }];
    }
  }

  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    // Publisher.post checked the dedicated authority and validation rules before signing.
    try {
      const result = await sendSteemComment(this.#auth, steemArticle(content, options?.steem));
      return { id: result.id, url: steemLink(result.id), error: PostErrorType.NO_ERROR };
    } catch (error) {
      const cause = error instanceof SteemError ? error : new SteemError("uncertain");
      if (cause.code === "authentication") throw new PostError(PostErrorType.CREDENTIALS_ERROR, cause.message);
      if (cause.code === "rate_limited") throw new PostError(PostErrorType.RATE_LIMIT_ERROR, cause.message);
      if (cause.code === "rejected") throw new PostError(PostErrorType.PUBLISH_REJECTED, cause.message);
      if (cause.code === "invalid_request") throw new PostError(PostErrorType.INVALID_CONTENT, cause.message);
      throw new PostError(PostErrorType.API_ERROR, cause.message);
    }
  }

  protected async fetchPostAnalytics(
    [{ postId }]: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<PostAnalytics[]> {
    const post = await steemContent(postId, this.#auth.username, signal).catch(analyticsError);
    const votes = Array.isArray(post.active_votes)
      ? post.active_votes.map((item) => number(record(item).percent))
      : undefined;
    const validVotes = votes?.every((value) => value !== undefined) ? votes : undefined;
    return [
      postAnalyticsResult("steem", postId, "ok", {
        url: steemLink(postId),
        publishedAt: steemTime(post.created),
        metrics: numericFields({ comments: post.children, likes: validVotes?.filter((v) => v > 0).length }),
        platformMetrics: numericFields({
          netVotes: post.net_votes,
          downvotes: validVotes?.filter((v) => v < 0).length,
        }),
      }),
    ];
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const account = await readSteemAccount(this.#auth, signal).catch(analyticsError);
    const counts = await steemFollows(this.#auth.username, signal).catch(analyticsError);
    return {
      platform: "steem",
      status: "ok",
      fetchedAt: new Date().toISOString(),
      metrics: numericFields({
        followers: counts.follower_count,
        following: counts.following_count,
        posts: account.post_count,
      }),
    };
  }
}
