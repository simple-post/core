import fs from "node:fs";
import path from "node:path";

import axios from "axios";
import FormData from "form-data";

import { fetchFacebookAccountAnalytics, fetchFacebookPostAnalytics } from "./analytics";
import { FACEBOOK_MAX_MEDIA_COUNT, FACEBOOK_VALIDATION_RULES } from "./validation";
import { FacebookVideoUpload } from "./video-upload";

import { PostError, PostErrorType } from "../../types";
import { getContentType, resolveMediaPath, TempFileManager } from "../../utils";
import { getDownloadedSourceUrl, rememberDownloadedSource } from "../../utils/resolved-media-source";
import { validateContentForPlatform } from "../../validation";
import { locateMentions } from "../../validation/attribution";
import { Publisher } from "../base";
import { graphIdReviver } from "../meta-id";

import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";
import type { CommentResult, PostResult } from "../../types";
import type { CommentTarget, PostOptions, Content, Image, PostOptionsWithCredentials, Video } from "../../types/post";
import type { PlatformValidationRules, ValidationResult } from "../../types/validation";
import type { AxiosInstance } from "axios";

const FACEBOOK_API_VERSION = "v25.0";

export class FacebookPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;

  static getValidationRules(): PlatformValidationRules {
    return FACEBOOK_VALIDATION_RULES;
  }

  private client: AxiosInstance;
  private pageAccessToken: string;
  private pageId: string;

  constructor(options?: PostOptionsWithCredentials) {
    super("Facebook", options, "facebook");

    // Validate the credentials
    if (!options?.facebook?.credentials) {
      throw new PostError(
        PostErrorType.CREDENTIALS_ERROR,
        "Facebook credentials are required in options.facebook.credentials",
      );
    }

    this.pageAccessToken = options.facebook.credentials.pageAccessToken;
    this.pageId = options.facebook.credentials.pageId;

    // Create the Facebook API client
    this.client = axios.create({
      parseReviver: graphIdReviver,
      baseURL: `https://graph.facebook.com/${FACEBOOK_API_VERSION}`,
      timeout: 30_000,
    });
  }

  private async uploadImage(
    image: Image,
    resolvedPath: string,
    tags?: NonNullable<PostOptions["facebook"]>["facebookTags"],
  ): Promise<string> {
    try {
      const formData = new FormData();

      // Add the media file
      const fileBuffer = fs.readFileSync(resolvedPath);
      formData.append("source", fileBuffer, {
        filename: path.basename(resolvedPath),
        contentType: getContentType(resolvedPath),
      });

      // Add common parameters
      formData.append("access_token", this.pageAccessToken);
      formData.append("published", "false");

      if (image.altText) formData.append("alt_text_custom", image.altText);
      if (tags?.length)
        formData.append(
          "tags",
          JSON.stringify(
            tags.map(({ userId, x, y }) => ({
              tag_uid: userId,
              x: x * 100,
              y: y * 100,
            })),
          ),
        );
      if (image.caption) formData.append("caption", image.caption);

      const response = await this.client.post(`/${this.pageId}/photos`, formData, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });

      return response.data.id;
    } catch (error: unknown) {
      this.throwIfCredentialRevoked(error);
      const err = error as { response?: { data?: { error?: { message?: string } } }; message?: string };
      this.logger.error(error instanceof Error ? error : String(error));

      throw new PostError(
        PostErrorType.API_ERROR,
        `Failed to upload image: ${err.response?.data?.error?.message || err.message || "Unknown error"}`,
        err.response?.data,
      );
    }
  }

  static validate(content: Content, options?: PostOptions["facebook"]): ValidationResult {
    return validateContentForPlatform("facebook", content, { facebook: options });
  }

  private async postVideo(
    video: Video,
    resolvedPath: string,
    options?: PostOptionsWithCredentials,
    contentText?: string,
  ): Promise<PostResult> {
    const source = { ...video, path: resolvedPath };
    if (!video.path) rememberDownloadedSource(source);
    const uploader = new FacebookVideoUpload(this.client, this.pageId, this.pageAccessToken, (error) => {
      this.throwIfCredentialRevoked(error);
    });
    const id = await uploader.publish({
      filePath: resolvedPath,
      fileUrl: getDownloadedSourceUrl(source),
      title: video.title,
      description: video.description ?? contentText,
      publishAt: options?.facebook?.publishAt,
    });
    return { id, error: PostErrorType.NO_ERROR };
  }

  /** Facebook can accept a post while stripping its Page mentions. Verify the unpublished post first. */
  private async publishMentionPost(postId: string, pageIds: string[], scheduled: boolean): Promise<PostResult> {
    if (!/^\d+(?:_\d+)?$/u.test(postId))
      throw new PostError(PostErrorType.API_ERROR, "Check Facebook for the submitted Page post.");
    const headers = { Authorization: `Bearer ${this.pageAccessToken}` };
    const accepted = { id: postId, error: PostErrorType.NO_ERROR };
    const warning = "Facebook accepted the post. Check the original Page mentions on Facebook.";
    type Tag = { id?: string | number; type?: string };
    type Receipt = {
      is_published?: boolean;
      message?: string;
      message_tags?: Tag[] | Record<string, Tag[]>;
      permalink_url?: string;
    };
    const inspect = (receipt: Receipt) => {
      const tags = receipt?.message_tags;
      const rows = Array.isArray(tags)
        ? tags
        : Object.entries(tags ?? {}).flatMap(([offset, values]) =>
            (offset === "data" || /^\d+$/u.test(offset)) && Array.isArray(values) ? values : [],
          );
      const ids = new Set<string>();
      for (const tag of rows) {
        if (tag?.type !== undefined && (typeof tag.type !== "string" || tag.type.toLowerCase() !== "page")) continue;
        if (typeof tag?.id === "string" || Number.isSafeInteger(tag?.id)) ids.add(String(tag.id));
      }
      const missing = pageIds.filter((id) => !ids.has(id)).length;
      const hasMessage = typeof receipt?.message === "string" && receipt.message.trim().length > 0;
      return { verified: hasMessage && missing === 0, missing, hasMessage, tagCount: rows.length };
    };
    let receipt: Receipt;
    try {
      const read = async () => {
        const response = await this.client.get<Receipt>(`/${postId}`, {
          headers,
          params: { fields: "is_published,message,message_tags,permalink_url" },
          timeout: 5000,
          maxRedirects: 0,
        });
        return response.data;
      };
      receipt = await read();
      // Tag indexing can lag behind creation. Retry only the read on the exact
      // unpublished object. Never attempt promotion without a complete receipt.
      if (!scheduled) {
        for (const delay of [1000, 2000]) {
          if (receipt?.is_published !== false || inspect(receipt).verified) break;
          await new Promise((resolve) => setTimeout(resolve, delay));
          receipt = await read();
        }
      }
    } catch {
      // A native schedule is already committed and must never be resubmitted.
      if (scheduled) return { ...accepted, message: warning };
      throw new PostError(
        PostErrorType.API_ERROR,
        "Could not verify the unpublished Facebook post. Check the Page before retrying.",
        { postId },
      );
    }
    const { verified, missing, hasMessage, tagCount } = inspect(receipt);
    if (scheduled) return verified ? accepted : { ...accepted, message: warning };
    // A Page's public URL can use a different ID from the Graph Page ID.
    // Only expose the native post link once publication is confirmed.
    const link = receipt?.permalink_url;
    const publishedResult =
      typeof link === "string" &&
      /^https:\/\/(?:www\.)?facebook\.com\/[a-zA-Z0-9][a-zA-Z0-9.]*\/posts\/(?:[0-9]+|pfbid[a-zA-Z0-9]+)\/?$/u.test(
        link,
      )
        ? { ...accepted, url: link }
        : accepted;
    if (receipt?.is_published === true) return verified ? publishedResult : { ...publishedResult, message: warning };
    if (receipt?.is_published !== false)
      throw new PostError(
        PostErrorType.API_ERROR,
        "Facebook did not confirm the post's visibility. Check the Page before retrying.",
        { postId },
      );
    if (!verified)
      throw new PostError(
        PostErrorType.PREPARATION_ERROR,
        tagCount === 0
          ? "Facebook returned no Page tags. The post remains unpublished. Check Page Mentions access and the target Page’s tagging settings."
          : "Facebook did not confirm every requested Page mention. The post remains unpublished. Check the target Page IDs.",
        { postId, missing, hasMessage, tagCount },
      );
    // Promote this exact object once. An ambiguous response is never permission to create another feed post.
    try {
      const published = await this.client.post(`/${postId}`, { is_published: true }, { headers, maxRedirects: 0 });
      if (published.data?.success === true || published.data === true) return publishedResult;
    } catch (error) {
      this.throwIfCredentialRevoked(error);
    }
    throw new PostError(PostErrorType.API_ERROR, "Check Facebook for publication of the verified Page post.", {
      postId,
    });
  }

  async postContent(content: Content, options: PostOptionsWithCredentials): Promise<PostResult> {
    if (options?.facebook?.placement === "both") return this.post(content, options);
    // Validate the content
    const validation = FacebookPublisher.validate(content, options?.facebook);
    if (!validation.isValid) {
      throw new PostError(PostErrorType.INVALID_CONTENT, "Facebook content validation failed", validation);
    }
    for (const warning of validation.warnings) {
      this.logger.warn(warning.message);
    }

    const tempFileManager = new TempFileManager();

    try {
      // If the post is a video, publish it directly to the page videos endpoint
      if (content.media && content.media.length === 1 && content.media[0].type === "video") {
        const video = content.media[0];
        const { path: resolvedPath, cleanup } = await resolveMediaPath(video);
        tempFileManager.add(cleanup);

        if (options?.facebook?.placement === "story") {
          const uploader = new FacebookVideoUpload(this.client, this.pageId, this.pageAccessToken, (error) =>
            this.throwIfCredentialRevoked(error),
          );
          return await uploader.publishStory(resolvedPath);
        }
        return await this.postVideo(video, resolvedPath, options, content.text);
      }

      const postData: Record<string, unknown> = {
        access_token: this.pageAccessToken,
      };

      // Add text message
      if (content.text) {
        let message = content.text;
        // Replace from right to left to preserve all original offsets.
        for (const mention of locateMentions(message, options?.facebook?.facebookMentions).reverse())
          message =
            message.slice(0, mention.start) + `@[${mention.pageId}]` + message.slice(mention.start + mention.length);
        postData.message = message;
      }

      // Add scheduling if specified
      if (options?.facebook?.publishAt) {
        const unixTimestamp = Math.floor(new Date(options.facebook.publishAt).getTime() / 1000);
        postData.scheduled_publish_time = unixTimestamp.toString();
        postData.published = false;
      }

      // Add the media
      if (content.media && content.media.length > 0) {
        const attachedMedia = [];
        for (const [index, media] of content.media.slice(0, FACEBOOK_MAX_MEDIA_COUNT).entries()) {
          // Resolve media path (download if URL)
          const { path: resolvedPath, cleanup } = await resolveMediaPath(media);
          tempFileManager.add(cleanup);

          // If we are here we know that the media is an Image. If the user is posting video, only 1 media is allowed and this case is handled above.
          const mediaId = await this.uploadImage(
            media as Image,
            resolvedPath,
            options?.facebook?.facebookTags?.filter((tag) => tag.mediaIndex === index),
          );

          this.logger.info(`Media uploaded: ${mediaId}`);

          attachedMedia.push({ media_fbid: mediaId });
        }

        postData.attached_media = JSON.stringify(attachedMedia);
      }

      const mentions = options.facebook?.facebookMentions;
      // Preserve a caller's native schedule. Immediate mentions must pass verification before going live.
      if (mentions?.length) postData.published = false;
      const response = await this.client.post(`/${this.pageId}/feed`, postData);
      if (mentions?.length)
        return await this.publishMentionPost(
          response.data.id,
          mentions.map(({ pageId }) => pageId),
          Boolean(options.facebook?.publishAt),
        );
      return { id: response.data.id, error: PostErrorType.NO_ERROR };
    } catch (error: unknown) {
      this.throwIfCredentialRevoked(error);
      if (error instanceof PostError) throw error;
      const err = error as { response?: { data?: { error?: { message?: string } } }; message?: string };
      this.logger.error(error instanceof Error ? error : String(error));

      throw new PostError(
        PostErrorType.API_ERROR,
        `Failed to post content: ${err.response?.data?.error?.message || err.message || "Unknown error"}`,
        err.response?.data,
      );
    } finally {
      await tempFileManager.cleanup();
    }
  }

  protected async commentContent(text: string, target: CommentTarget): Promise<CommentResult> {
    if (text.length > 8000) {
      throw new PostError(PostErrorType.INVALID_CONTENT, "Facebook comments cannot exceed 8,000 characters.");
    }

    try {
      const response = await this.client.post(`/${encodeURIComponent(target.postId)}/comments`, {
        message: text,
        access_token: this.pageAccessToken,
      });

      return {
        id: response.data?.id,
        error: PostErrorType.NO_ERROR,
      };
    } catch (error: unknown) {
      this.throwIfCredentialRevoked(error);
      const err = error as {
        response?: { status?: number; data?: { error?: { message?: string; code?: number } } };
        message?: string;
      };
      this.logger.error(error instanceof Error ? error : String(error));
      const status = err.response?.status;
      let errorType = PostErrorType.API_ERROR;
      switch (status) {
        case 401: {
          errorType = PostErrorType.CREDENTIALS_ERROR;
          break;
        }
        case 429: {
          errorType = PostErrorType.RATE_LIMIT_ERROR;
          break;
        }
        case 400:
        case 403: {
          {
            errorType = PostErrorType.PUBLISH_REJECTED;
            // No default
          }
          break;
        }
      }

      throw new PostError(
        errorType,
        `Failed to comment on Facebook: ${err.response?.data?.error?.message || err.message || "Unknown error"}`,
        err.response?.data,
      );
    }
  }

  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<PostAnalytics[]> {
    return fetchFacebookPostAnalytics(this.client, this.pageAccessToken, targets, signal);
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    return fetchFacebookAccountAnalytics(this.client, this.pageId, this.pageAccessToken, signal);
  }
}
