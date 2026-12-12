import { openAsBlob } from "node:fs";

import {
  LemmyError,
  lemmyRequest,
  ownedPost,
  parseId,
  verifyLemmyConnection,
  type LemmyCredentials,
  type LemmySession,
} from "./client";
import { LEMMY_VALIDATION_RULES, lemmyTitle } from "./validation";

import { record, string } from "../../social/shared";
import { PostError, PostErrorType } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { numericFields, pickMetrics, postAnalyticsResult, toFiniteNumber } from "../../utils/analytics";
import { validateContentForPlatform } from "../../validation";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget } from "../../analytics";
import type { PostResult } from "../../types";
import type { Content, LemmyOptions, Media, PostOptionsWithCredentials } from "../../types/post";

async function uploadImage(session: LemmySession, item: Media) {
  if (!item.path || item.type !== "image") throw new LemmyError(400);
  const form = new FormData();
  const suffix = item.contentType?.split("/")[1]?.replaceAll(/[^a-z0-9]/giu, "") || "jpg";
  form.set("images[]", await openAsBlob(item.path, { type: item.contentType }), "image." + suffix);
  const data = await lemmyRequest(session, "image", form);
  if (session.apiVersion === "v3") {
    const file = Array.isArray(data.files) && string(record(data.files[0]).file);
    if (data.msg !== "ok" || !file || !/^[-a-z0-9_]+\.[a-z0-9]+$/iu.test(file)) throw new LemmyError(0);
    return session.instanceUrl + "/pictrs/image/" + file;
  }
  const url = string(data.image_url);
  if (
    !url ||
    !URL.canParse(url) ||
    new URL(url).origin !== session.instanceUrl ||
    new URL(url).username ||
    new URL(url).password
  )
    throw new LemmyError(0);
  return url;
}

export class LemmyPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  private readonly credentials: LemmyCredentials;
  private ready?: Awaited<ReturnType<typeof verifyLemmyConnection>>;

  constructor(options?: PostOptionsWithCredentials) {
    super("Lemmy", options, "lemmy");
    const credentials = options?.lemmy?.credentials;
    if (!credentials?.accessToken || !credentials.instanceUrl || !credentials.community)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Provide your Lemmy server, community and access token.");
    this.credentials = credentials;
  }
  static getValidationRules() {
    return LEMMY_VALIDATION_RULES;
  }
  static validate(content: Content, options?: LemmyOptions) {
    return validateContentForPlatform("lemmy", content, { lemmy: options });
  }

  async validateReadiness() {
    this.ready = undefined;
    try {
      const current = await verifyLemmyConnection(this.credentials);
      if (current.restricted) throw new LemmyError(403);
      this.ready = current;
      return [];
    } catch (error) {
      return [
        readinessFailure(
          "lemmy",
          error instanceof LemmyError && [400, 401, 403, 404].includes(error.response.status)
            ? new PostError(PostErrorType.CREDENTIALS_ERROR, error.message)
            : error,
        ),
      ];
    }
  }

  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const settings = options?.lemmy;
    const validation = LemmyPublisher.validate(content, settings);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation);
    // Do not upload if readiness returned an inconclusive warning.
    if (!this.ready)
      throw new PostError(
        PostErrorType.PREPARATION_ERROR,
        "Could not verify the Lemmy account and community. No post was submitted.",
      );
    const session = { ...this.ready.metadata, accessToken: this.credentials.accessToken };
    const image = content.media?.[0];
    const url = image
      ? await uploadImage(session, image).catch(() => {
          throw new PostError(
            PostErrorType.PREPARATION_ERROR,
            "Lemmy did not confirm the image upload. Check instance limits. No post was submitted.",
          );
        })
      : settings?.link;
    const alt = settings?.altText ?? (image?.type === "image" ? image.caption : undefined);
    try {
      const result = await lemmyRequest(session, "post", {
        name: lemmyTitle(content, settings),
        community_id: session.communityId,
        ...(content.text?.trim() && { body: content.text }),
        ...(url && { url }),
        ...(alt && { alt_text: alt }),
        nsfw: this.ready.sensitive || settings?.sensitive === true,
      });
      const post = ownedPost(session, record(result.post_view));
      return {
        id: String(post.id),
        url: session.instanceUrl + "/post/" + String(post.id),
        error: PostErrorType.NO_ERROR,
      };
    } catch (error) {
      if (error instanceof LemmyError) {
        const { status } = error.response;
        if (status === 429) throw new PostError(PostErrorType.RATE_LIMIT_ERROR, error.message);
        if (status === 401) throw new PostError(PostErrorType.CREDENTIALS_ERROR, error.message);
        if ([400, 403, 413, 422].includes(status)) throw new PostError(PostErrorType.PUBLISH_REJECTED, error.message);
      }
      throw new PostError(
        PostErrorType.API_ERROR,
        "Lemmy did not confirm publication. Check the community before retrying.",
      );
    }
  }

  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ) {
    const current = await verifyLemmyConnection(this.credentials, signal);
    const session = { ...current.metadata, accessToken: this.credentials.accessToken };
    return Promise.all(
      targets.map(async ({ postId }) => {
        const expected = parseId(postId);
        if (!expected) return postAnalyticsResult("lemmy", postId, "not_found");
        const data = await lemmyRequest(session, "post?id=" + postId, undefined, signal);
        const view = record(data.post_view);
        const post = ownedPost(session, view, expected);
        const counts = session.apiVersion === "v3" ? record(view.counts) : post;
        const metrics = pickMetrics(counts, { upvotes: "likes", comments: "comments" });
        if (Object.keys(metrics).length === 0) throw new LemmyError(0);
        return postAnalyticsResult("lemmy", postId, "ok", {
          metrics,
          url: session.instanceUrl + "/post/" + postId,
          publishedAt: string(post.published_at) ?? string(post.published),
          platformMetrics: numericFields({ score: counts.score, downvotes: counts.downvotes, upvotes: counts.upvotes }),
        });
      }),
    );
  }
  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const current = await verifyLemmyConnection(this.credentials, signal);
    const posts = toFiniteNumber(current.postCount);
    if (posts === undefined) throw new LemmyError(0);
    return {
      platform: "lemmy",
      status: "ok",
      metrics: { posts },
      platformMetrics: numericFields({ comment_count: current.commentCount }),
      fetchedAt: new Date().toISOString(),
    };
  }
}
