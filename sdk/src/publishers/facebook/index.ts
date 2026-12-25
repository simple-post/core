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

      // Post to Facebook page feed (for non-video posts)
      const response = await this.client.post(`/${this.pageId}/feed`, postData);

      return {
        id: response.data.id,
        error: PostErrorType.NO_ERROR,
      };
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
