import {
  hiveDate,
  HiveError,
  hivePost,
  hiveUrl,
  hiveProfile,
  publishHiveComment,
  verifyHiveConnection,
  type HiveCredentials,
} from "./client";
import { HIVE_VALIDATION_RULES, hiveArticle } from "./validation";

import { record } from "../../social/shared";
import { PostError, PostErrorType, type PostResult } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { numericFields, pickMetrics, postAnalyticsResult, toFiniteNumber } from "../../utils/analytics";
import { validateContentForPlatform } from "../../validation";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget } from "../../analytics";
import type { Content, HiveOptions, PostOptionsWithCredentials } from "../../types/post";

export class HivePublisher extends Publisher {
  static readonly mediaRequirement = "either" as const;
  static getValidationRules() {
    return HIVE_VALIDATION_RULES;
  }
  static validate(content: Content, options?: HiveOptions) {
    return validateContentForPlatform("hive", content, { hive: options });
  }
  readonly #credentials: HiveCredentials;
  constructor(options?: PostOptionsWithCredentials) {
    const { credentials: c, ...settings } = options?.hive ?? {};
    super("Hive", { common: options?.common, hive: settings }, "hive");
    if (!c?.username || !c.postingKey)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Provide a Hive username and dedicated posting key.");
    this.#credentials = { ...c };
  }
  async validateReadiness() {
    try {
      await verifyHiveConnection(this.#credentials);
      return [];
    } catch (error) {
      return [
        readinessFailure(
          "hive",
          error instanceof HiveError && error.response.status === 401
            ? new PostError(PostErrorType.CREDENTIALS_ERROR, error.message)
            : error,
        ),
      ];
    }
  }
  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const settings = options?.hive;
    const validation = HivePublisher.validate(content, settings);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation);
    try {
      const result = await publishHiveComment(this.#credentials, hiveArticle(content, settings));
      return { ...result, error: PostErrorType.NO_ERROR };
    } catch (error) {
      if (!(error instanceof HiveError))
        throw new PostError(PostErrorType.API_ERROR, "Hive publication could not be confirmed.");
      const status = error.response.status;
      if (status === 401) throw new PostError(PostErrorType.CREDENTIALS_ERROR, error.message);
      if (status === 429) throw new PostError(PostErrorType.RATE_LIMIT_ERROR, error.message);
      throw new PostError(status === 0 ? PostErrorType.API_ERROR : PostErrorType.PREPARATION_ERROR, error.message);
    }
  }
  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ) {
    const { username } = await verifyHiveConnection(this.#credentials, signal);
    return Promise.all(
      targets.map(async ({ postId }) => {
        const post = await hivePost(username, postId, signal);
        const metrics = pickMetrics(post, { children: "comments", reblogs: "shares" });
        // total_votes includes downvotes. Only count positive votes when the
        // complete voter list, including vote direction, was actually supplied.
        const votes = toFiniteNumber(record(post.stats).total_votes);
        const entries = post.active_votes;
        if (
          Array.isArray(entries) &&
          entries.length === votes &&
          entries.every((v) => toFiniteNumber(record(v).rshares) !== undefined)
        )
          metrics.likes = entries.filter((v) => Number(record(v).rshares) > 0).length;
        if (Object.keys(metrics).length === 0) throw new HiveError(503);
        return postAnalyticsResult("hive", postId, "ok", {
          metrics,
          platformMetrics: numericFields({ total_votes: votes }),
          publishedAt: hiveDate(post.created),
          url: hiveUrl(postId, post.category),
        });
      }),
    );
  }
  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const { username } = await verifyHiveConnection(this.#credentials, signal);
    const profile = await hiveProfile(username, signal);
    const stats = record(profile.stats);
    const metrics = numericFields({
      followers: stats.followers,
      following: stats.following,
      posts: profile.post_count,
    });
    if (Object.keys(metrics).length === 0) throw new HiveError(503);
    return { platform: "hive", status: "ok", metrics, fetchedAt: new Date().toISOString() };
  }
}
