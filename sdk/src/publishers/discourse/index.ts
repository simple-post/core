import { openAsBlob } from "node:fs";

import {
  DiscourseError,
  forumOrigin,
  forumRequest,
  getTopic,
  positive,
  verifyDiscourseConnection,
  type DiscourseCredentials,
} from "./client";
import { DISCOURSE_VALIDATION_RULES, topicTitle, validateDiscourseContent } from "./validation";

import { record, number, string } from "../../social/shared";
import { PostError, PostErrorType } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { numericFields, pickMetrics, postAnalyticsResult } from "../../utils/analytics";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget } from "../../analytics";
import type { PostResult } from "../../types";
import type { Content, PostOptionsWithCredentials } from "../../types/post";

async function compose(credentials: DiscourseCredentials, content: Content) {
  const parts = [content.text ?? ""];
  for (const item of content.media ?? []) {
    if (!item.path)
      throw new PostError(PostErrorType.PREPARATION_ERROR, "Download Discourse attachments before posting.");
    const extension =
      item.contentType?.split("/")[1]?.replaceAll(/[^a-z0-9]/giu, "") || (item.type === "image" ? "jpg" : "mp4");
    const form = new FormData();
    form.set("upload_type", "composer");
    form.set("synchronous", "true");
    form.set("file", await openAsBlob(item.path, { type: item.contentType }), `attachment.${extension}`);
    const data = await forumRequest(credentials, "/uploads.json", form);
    const url = string(data.short_url);
    if (!url || !/^upload:\/\/[a-z0-9._-]+$/iu.test(url)) throw new DiscourseError(0);
    const name = item.type === "image" ? item.caption : "video";
    const alt = (name || "image").replaceAll(/[[\]\\\r\n]/gu, " ");
    parts.push(`![${alt}](${url})`);
  }
  return parts.filter(Boolean).join("\n\n");
}

export class DiscoursePublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  private readonly credentials: DiscourseCredentials;
  constructor(options?: PostOptionsWithCredentials) {
    super("Discourse", options, "discourse");
    if (!options?.discourse?.credentials)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Provide Discourse credentials and a category ID.");
    this.credentials = options.discourse.credentials;
  }
  static getValidationRules() {
    return DISCOURSE_VALIDATION_RULES;
  }
  static validate = validateDiscourseContent;
  async validateReadiness() {
    try {
      await verifyDiscourseConnection(this.credentials);
      return [];
    } catch (error) {
      return [
        readinessFailure(
          "discourse",
          error instanceof DiscourseError && [400, 401, 403, 404].includes(error.response.status)
            ? new PostError(PostErrorType.CREDENTIALS_ERROR, error.message)
            : error,
        ),
      ];
    }
  }

  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const title = topicTitle(content, options?.discourse?.title);
    const validation = validateDiscourseContent(content, title);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation);
    const raw = await compose(this.credentials, content).catch(() => {
      throw new PostError(
        PostErrorType.PREPARATION_ERROR,
        "Discourse attachment upload failed. Check forum file permissions and limits.",
      );
    });
    try {
      const post = await forumRequest(this.credentials, "/posts.json", {
        title,
        raw,
        category: this.credentials.categoryId,
      });
      if (!positive(post.topic_id) || post.post_number !== 1)
        throw new PostError(
          PostErrorType.API_ERROR,
          "Discourse did not confirm a published topic. Check the moderation queue before retrying.",
        );
      const id = String(post.topic_id);
      return { id, url: `${forumOrigin(this.credentials.instanceUrl)}/t/${id}`, error: PostErrorType.NO_ERROR };
    } catch (error) {
      if (!(error instanceof DiscourseError)) throw error;
      const status = error.response.status;
      if (status === 429) throw new PostError(PostErrorType.RATE_LIMIT_ERROR, error.message);
      if (status === 401) throw new PostError(PostErrorType.CREDENTIALS_ERROR, error.message);
      throw new PostError(
        [400, 403, 404, 413, 422].includes(status) ? PostErrorType.PUBLISH_REJECTED : PostErrorType.API_ERROR,
        error.message,
      );
    }
  }

  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ) {
    return Promise.all(
      targets.map(async ({ postId }) => {
        const topic = await getTopic(this.credentials, postId, signal);
        const metrics = pickMetrics(topic, { views: "views", like_count: "likes" });
        const count = number(topic.posts_count);
        if (count !== undefined && count >= 1) metrics.comments = count - 1;
        return postAnalyticsResult("discourse", postId, "ok", {
          metrics,
          platformMetrics: numericFields({ reply_count: topic.reply_count, posts_count: count }),
        });
      }),
    );
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const data = await forumRequest(
      this.credentials,
      `/u/${encodeURIComponent(this.credentials.username)}/summary.json`,
      undefined,
      signal,
    );
    const summary = record(data.user_summary);
    if (Object.keys(summary).length === 0) throw new DiscourseError(0);
    const posts = number(summary.post_count);
    const likes = number(summary.likes_received);
    return {
      platform: "discourse",
      status: "ok",
      metrics: { ...(posts !== undefined && { posts }), ...(likes !== undefined && { totalLikes: likes }) },
      platformMetrics: numericFields(summary),
      fetchedAt: new Date().toISOString(),
    };
  }
}
