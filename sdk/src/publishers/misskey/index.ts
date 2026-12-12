import { createReadStream } from "node:fs";

import FormData from "form-data";

import {
  createdNote,
  misskeyId,
  misskeyObject,
  misskeyOrigin,
  MisskeyFailure,
  noteLink,
  reactionTotal,
  readNote,
  restrictAudience,
  verifyMisskeyAccount,
} from "./client";
import { MISSKEY_VALIDATION_RULES, validateMisskeyContent } from "./validation";

import { number, string } from "../../social/shared";
import { PostError, PostErrorType } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { numericFields, pickMetrics, postAnalyticsResult } from "../../utils/analytics";
import { resolveMediaPath } from "../../utils/media";
import { validateContentForPlatform } from "../../validation";
import { Publisher } from "../base";

import type { MisskeyCredentials } from "./client";
import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";
import type { PostResult } from "../../types";
import type {
  Content,
  MisskeyOptions,
  Media,
  PostOptionsWithCredentials,
  QuoteTarget,
  RepostTarget,
} from "../../types/post";
import type { ValidationIssue } from "../../types/validation";

export class MisskeyPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  private readonly credentials: MisskeyCredentials;

  constructor(options?: PostOptionsWithCredentials) {
    super("Misskey", options, "misskey");
    const credentials = options?.misskey?.credentials;
    if (!credentials?.accessToken || !credentials.instanceUrl)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Misskey requires an instance and access token.");
    this.credentials = {
      instanceUrl: misskeyOrigin(credentials.instanceUrl),
      accessToken: credentials.accessToken,
    };
  }

  static getValidationRules() {
    return MISSKEY_VALIDATION_RULES;
  }

  static validate(content: Content, options?: MisskeyOptions) {
    return validateContentForPlatform("misskey", content, { misskey: options });
  }

  async validateReadiness(content: Content): Promise<ValidationIssue[]> {
    try {
      await verifyMisskeyAccount(this.credentials);
      const meta = await misskeyObject(this.credentials, "meta", { detail: true });
      const limit = number(meta.maxNoteTextLength);
      const actual = [...(content.text ?? "")].length;
      if (limit && actual > limit)
        return [
          {
            platform: "misskey",
            severity: "error",
            code: "text_too_long",
            field: "text",
            actual,
            limit,
            message: `This Misskey server allows up to ${limit} characters per note.`,
          },
        ];
      return [];
    } catch (error) {
      const status = error instanceof MisskeyFailure ? error.statusCode : undefined;
      return [readinessFailure("misskey", { response: { status: status === 403 ? 401 : status } })];
    }
  }

  private async upload(media: Media, sensitive: boolean): Promise<string> {
    const { path, cleanup } = await resolveMediaPath(media);
    const form = new FormData();
    const file = createReadStream(path);
    try {
      // Avoid duplicate detection reusing a Drive file with different
      // sensitivity or alt text. Fields precede the multipart file part.
      form.append("force", "true");
      form.append("isSensitive", String(sensitive));
      const description = media.type === "image" ? media.caption : media.description;
      if (description) form.append("comment", description);
      form.append("file", file, {
        filename: "attachment." + (media.contentType?.split("/")[1] || "bin"),
        contentType: media.contentType,
      });
      const uploaded = await misskeyObject(this.credentials, "drive/files/create", form);
      if (!misskeyId(uploaded.id) || (sensitive && uploaded.isSensitive !== true)) throw new MisskeyFailure();
      return uploaded.id;
    } finally {
      file.destroy();
      await cleanup();
    }
  }

  protected async repostContent(target: RepostTarget, options?: PostOptionsWithCredentials): Promise<PostResult> {
    return this.publishNote({}, options, target, true);
  }

  protected async quoteContent(
    content: Content,
    target: QuoteTarget,
    options?: PostOptionsWithCredentials,
  ): Promise<PostResult> {
    return this.publishNote(content, options, target);
  }

  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    return this.publishNote(content, options);
  }

  private async publishNote(
    content: Content,
    options?: PostOptionsWithCredentials,
    target?: QuoteTarget | RepostTarget,
    renote = false,
  ): Promise<PostResult> {
    const settings = options?.misskey ?? this.initialOptions?.misskey ?? {};
    const validation = renote
      ? validateMisskeyContent(content, settings, true)
      : MisskeyPublisher.validate(content, settings);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation.errors);
    if (target && (!misskeyId(target.postId) || settings.replyToId))
      throw new PostError(PostErrorType.INVALID_CONTENT, "Use one valid Misskey reply or Renote target.");
    if (renote && settings.spoilerText)
      throw new PostError(PostErrorType.INVALID_CONTENT, "Add a note when setting a content warning on a Renote.");
    let sending = false;
    try {
      const references = { replyId: settings.replyToId, renoteId: target?.postId };
      const targetId = references.replyId ?? references.renoteId;
      const audience = targetId
        ? restrictAudience(settings, await readNote(this.credentials, targetId))
        : { visibility: settings.visibility ?? "public", localOnly: settings.localOnly ?? false };
      const fileIds: string[] = [];
      for (const media of content.media ?? []) fileIds.push(await this.upload(media, Boolean(settings.sensitive)));
      sending = true;
      const response = await misskeyObject(this.credentials, "notes/create", {
        ...references,
        ...audience,
        ...(content.text?.trim() && { text: content.text }),
        ...(fileIds.length > 0 && { fileIds }),
        ...(settings.spoilerText && { cw: settings.spoilerText }),
      });
      const note = createdNote(response, references);
      return {
        id: note.id,
        url: noteLink(this.credentials, note.id),
        error: PostErrorType.NO_ERROR,
        extraData: { platformData: audience },
      };
    } catch (error) {
      const status = error instanceof MisskeyFailure ? error.statusCode : undefined;
      if (status === 401 || status === 403)
        throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Check the Misskey token permissions and reconnect.");
      if (status === 429)
        throw new PostError(PostErrorType.RATE_LIMIT_ERROR, "Misskey rate limit reached. Try again later.");
      if (!sending)
        throw new PostError(
          PostErrorType.PREPARATION_ERROR,
          "Could not prepare this Misskey note. Check the target and Drive uploads.",
        );
      if (status && [400, 404, 413, 422].includes(status))
        throw new PostError(
          PostErrorType.PUBLISH_REJECTED,
          "Misskey rejected the note. Check its audience and your server’s limits.",
        );
      throw new PostError(
        PostErrorType.API_ERROR,
        "Misskey could not confirm publication. Check your profile before retrying.",
      );
    }
  }

  protected async fetchPostAnalytics(
    [{ postId }]: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<PostAnalytics[]> {
    if (!misskeyId(postId)) return [postAnalyticsResult("misskey", postId, "not_found")];
    const note = await readNote(this.credentials, postId, signal);
    const platformMetrics = numericFields({
      reactionCount: reactionTotal(note),
      repliesCount: note.repliesCount,
      renoteCount: note.renoteCount,
    });
    return [
      postAnalyticsResult("misskey", postId, "ok", {
        platformMetrics,
        metrics: pickMetrics(platformMetrics, {
          reactionCount: "likes",
          repliesCount: "comments",
          renoteCount: "shares",
        }),
        publishedAt: string(note.createdAt),
        url: noteLink(this.credentials, postId),
      }),
    ];
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const account = await verifyMisskeyAccount(this.credentials, signal);
    return {
      platform: "misskey",
      status: "ok",
      fetchedAt: new Date().toISOString(),
      metrics: numericFields({ followers: account.followers, following: account.following, posts: account.posts }),
      platformMetrics: numericFields({
        followersCount: account.followers,
        followingCount: account.following,
        notesCount: account.posts,
      }),
    };
  }
}
