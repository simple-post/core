import { createReadStream } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

import FormData from "form-data";

import {
  createMastodonStatus,
  mastodonId,
  mastodonLink,
  MastodonFailure,
  mastodonRequest,
  normalizeMastodonInstance,
  verifyMastodonAccount,
} from "./client";
import { MASTODON_VALIDATION_RULES, mastodonLength } from "./validation";

import { number, record, string } from "../../social/shared";
import { PostError, PostErrorType } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { numericFields, pickMetrics, postAnalyticsResult } from "../../utils/analytics";
import { resolveMediaPath } from "../../utils/media";
import { validateContentForPlatform } from "../../validation";
import { Publisher } from "../base";

import type { MastodonCredentials } from "./client";
import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";
import type { PostResult } from "../../types";
import type {
  Content,
  MastodonOptions,
  Media,
  PostOptions,
  PostOptionsWithCredentials,
  QuoteTarget,
  RepostTarget,
} from "../../types/post";
import type { ValidationIssue } from "../../types/validation";

export class MastodonPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  private readonly credentials: MastodonCredentials;

  constructor(options?: PostOptionsWithCredentials) {
    super("Mastodon", options, "mastodon");
    const credentials = options?.mastodon?.credentials;
    if (!credentials?.accessToken || !credentials.instanceUrl)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Mastodon requires an instance and access token.");
    this.credentials = {
      instanceUrl: normalizeMastodonInstance(credentials.instanceUrl),
      accessToken: credentials.accessToken,
    };
  }

  static getValidationRules() {
    return MASTODON_VALIDATION_RULES;
  }

  static validate(content: Content, options?: MastodonOptions) {
    return validateContentForPlatform("mastodon", content, { mastodon: options });
  }

  async validateReadiness(content: Content, options?: PostOptions): Promise<ValidationIssue[]> {
    try {
      await verifyMastodonAccount(this.credentials);
      const instance = await mastodonRequest(this.credentials, "v2/instance");
      const config = record(instance.configuration);
      const statuses = record(config.statuses);
      const attachments = record(config.media_attachments);
      const reserved = number(statuses.characters_reserved_per_url);
      const length =
        mastodonLength(content.text ?? "", reserved && reserved > 0 && reserved < 1000 ? Math.floor(reserved) : 23) +
        mastodonLength(options?.mastodon?.spoilerText ?? "");
      const errors: ValidationIssue[] = [];
      const check = (code: string, field: string, actual: number, limit: unknown) => {
        if (typeof limit === "number" && actual > limit)
          errors.push({
            platform: "mastodon",
            severity: "error",
            code,
            field,
            actual,
            limit,
            message: `This Mastodon server limits ${field} to ${limit}. Received ${actual}.`,
          });
      };
      check("text_too_long", "characters", length, statuses.max_characters);
      check("too_many_media", "attachments", content.media?.length ?? 0, statuses.max_media_attachments);
      for (const item of content.media ?? []) {
        check("media_too_large", `${item.type} bytes`, item.size ?? 0, attachments[`${item.type}_size_limit`]);
        if (
          item.contentType &&
          Array.isArray(attachments.supported_mime_types) &&
          !attachments.supported_mime_types.includes(item.contentType)
        )
          errors.push({
            platform: "mastodon",
            severity: "error",
            code: "unsupported_format",
            field: "media",
            message: "This Mastodon server does not support this attachment format.",
          });
      }
      return errors;
    } catch (error) {
      if (error instanceof MastodonFailure && error.statusCode && [401, 403, 429].includes(error.statusCode))
        return [
          readinessFailure("mastodon", { response: { status: error.statusCode === 403 ? 401 : error.statusCode } }),
        ];
      return [readinessFailure("mastodon", error)];
    }
  }

  private async upload(media: Media): Promise<string> {
    const { path, cleanup } = await resolveMediaPath(media);
    const form = new FormData();
    const file = createReadStream(path);
    try {
      form.append("file", file, {
        filename: "attachment." + (media.contentType?.split("/")[1] || "bin"),
        contentType: media.contentType,
      });
      const description = media.type === "image" ? media.caption : media.description;
      if (description) form.append("description", description);
      const attachment = await mastodonRequest(this.credentials, "v2/media", { data: form });
      const id = attachment.id;
      if (!mastodonId(id)) throw new MastodonFailure();
      if (string(attachment.url)) return id;
      // v2 can return 202 before transcoding completes. Only reference ready media.
      const signal = AbortSignal.timeout(90_000);
      while (!signal.aborted) {
        await delay(1500, undefined, { signal });
        const ready = await mastodonRequest(this.credentials, `v1/media/${id}`, { signal });
        if (ready.id !== id) throw new MastodonFailure();
        if (string(ready.url)) return id;
      }
      throw new MastodonFailure();
    } finally {
      file.destroy();
      await cleanup();
    }
  }

  protected async repostContent(target: RepostTarget, options?: PostOptionsWithCredentials): Promise<PostResult> {
    if (!mastodonId(target.postId)) throw new PostError(PostErrorType.INVALID_CONTENT, "Invalid Mastodon status ID.");
    const path = `v1/statuses/${target.postId}`;
    let sending = false;
    try {
      // The boost endpoint defaults to public. Preserve the narrower of the
      // published audience and an explicit choice on this request.
      const source = await mastodonRequest(this.credentials, path);
      const audience = string(source.visibility);
      if (source.id !== target.postId || !audience || !["public", "unlisted", "private"].includes(audience))
        throw new PostError(PostErrorType.INVALID_CONTENT, "Cannot boost this Mastodon status.");
      const visibility =
        ["private", "unlisted"].find((value) => value === audience || value === options?.mastodon?.visibility) ??
        "public";
      sending = true;
      const boost = await mastodonRequest(this.credentials, path + "/reblog", { data: { visibility } });
      if (!mastodonId(boost.id) || record(boost.reblog).id !== target.postId) throw new MastodonFailure();
      return { id: boost.id, url: mastodonLink(boost.url) ?? mastodonLink(source.url), error: PostErrorType.NO_ERROR };
    } catch (error) {
      this.publishFailure(error, sending);
    }
  }

  protected async quoteContent(
    content: Content,
    target: QuoteTarget,
    options?: PostOptionsWithCredentials,
  ): Promise<PostResult> {
    if (!mastodonId(target.postId)) throw new PostError(PostErrorType.INVALID_CONTENT, "Invalid Mastodon quote ID.");
    // Older servers ignore unknown parameters and would publish an ordinary post.
    const instance = await mastodonRequest(this.credentials, "v2/instance");
    if ((number(record(instance.api_versions).mastodon) ?? 0) < 7)
      throw new PostError(PostErrorType.INVALID_CONTENT, "Native quotes require Mastodon 4.5 or later.");
    return this.publishStatus(content, options, target.postId);
  }

  async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    return this.publishStatus(content, options);
  }

  private async publishStatus(
    content: Content,
    options?: PostOptionsWithCredentials,
    quoteId?: string,
  ): Promise<PostResult> {
    const settings = options?.mastodon;
    const validation = MastodonPublisher.validate(content, settings);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation.errors);
    let sending = false;
    try {
      const ids: string[] = [];
      for (const item of content.media ?? []) ids.push(await this.upload(item));
      sending = true;
      const status = await createMastodonStatus(this.credentials, {
        status: content.text ?? "",
        ...(ids.length > 0 && { media_ids: ids }),
        visibility: settings?.visibility,
        in_reply_to_id: settings?.replyToId,
        quoted_status_id: quoteId,
        spoiler_text: settings?.spoilerText,
        sensitive: settings?.sensitive,
      });
      if (!mastodonId(status.id)) throw new MastodonFailure();
      return {
        id: status.id,
        url: mastodonLink(status.url),
        error: PostErrorType.NO_ERROR,
        extraData: {
          platformData: {
            visibility: string(status.visibility) ?? settings?.visibility,
            quotesAvailable: typeof status.quotes_count === "number",
          },
        },
      };
    } catch (error) {
      this.publishFailure(error, sending);
    }
  }

  private publishFailure(error: unknown, sending: boolean): never {
    if (error instanceof PostError) throw error;
    const code = error instanceof MastodonFailure ? error.statusCode : undefined;
    if (code === 401 || code === 403)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Check the Mastodon token permissions and reconnect.");
    if (code === 429)
      throw new PostError(PostErrorType.RATE_LIMIT_ERROR, "Mastodon rate limit reached. Try again later.");
    if (!sending)
      throw new PostError(
        PostErrorType.PREPARATION_ERROR,
        "Mastodon could not prepare this post. No status was created.",
      );
    if (code && [400, 404, 413, 422].includes(code))
      throw new PostError(
        PostErrorType.PUBLISH_REJECTED,
        "Mastodon rejected this status. Check your instance’s posting limits.",
      );
    throw new PostError(
      PostErrorType.API_ERROR,
      "Mastodon could not confirm publication. Check your profile before retrying.",
    );
  }

  protected async fetchPostAnalytics(
    [{ postId }]: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<PostAnalytics[]> {
    if (!mastodonId(postId)) return [postAnalyticsResult("mastodon", postId, "not_found")];
    const status = await mastodonRequest(this.credentials, `v1/statuses/${postId}`, { signal });
    if (status.id !== postId) throw new MastodonFailure();
    // Whitelist only aggregate counts. Other numeric fields include the
    // local status and author IDs, which must remain strings.
    const { favourites_count, reblogs_count, replies_count, quotes_count } = status;
    const platformMetrics = numericFields({ favourites_count, reblogs_count, replies_count, quotes_count });
    return [
      postAnalyticsResult("mastodon", postId, "ok", {
        platformMetrics,
        metrics: pickMetrics(platformMetrics, {
          favourites_count: "likes",
          reblogs_count: "shares",
          replies_count: "comments",
          quotes_count: "quotes",
        }),
        publishedAt: string(status.created_at),
        url: mastodonLink(status.url),
      }),
    ];
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const account = await verifyMastodonAccount(this.credentials, signal);
    return {
      platform: "mastodon",
      status: "ok",
      metrics: numericFields({ followers: account.followers, following: account.following, posts: account.posts }),
      platformMetrics: numericFields({
        followers_count: account.followers,
        following_count: account.following,
        statuses_count: account.posts,
      }),
      fetchedAt: new Date().toISOString(),
    };
  }
}
