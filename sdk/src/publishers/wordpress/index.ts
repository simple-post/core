import { openAsBlob } from "node:fs";
import path from "node:path";

import { fetchWordPressAccountAnalytics, fetchWordPressPostAnalytics } from "./analytics";
import {
  literal,
  readSite,
  requestWordPress,
  safeUrl,
  siteUrl,
  wordPressId,
  WordPressError,
  type WordPressCredentials,
} from "./api";
import { parseWordPressMarkdown, type WordPressNode } from "./markdown";
import { WORDPRESS_VALIDATION_RULES } from "./validation";

import { PostError, PostErrorType } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { validateContentForPlatform } from "../../validation";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";
import type { PostResult } from "../../types";
import type { Content, Media, PostOptions, PostOptionsWithCredentials } from "../../types/post";
import type { ValidationIssue, PlatformValidationRules, ValidationResult } from "../../types/validation";

function renderNode(node: WordPressNode): string {
  if (typeof node === "string") return literal(node);
  if (node.tag === "hr" || node.tag === "br") return `<${node.tag} />`;
  let attrs = "";
  if (node.href) attrs = ` href="${literal(node.href)}"`;
  else if (node.start !== undefined) attrs = ` start="${node.start}"`;
  return `<${node.tag}${attrs}>${node.children.map((child) => renderNode(child)).join("")}</${node.tag}>`;
}

/** Import one file at a time to preserve order even if WordPress rejects an individual attachment. */
async function uploadMedia(credentials: WordPressCredentials, item: Media): Promise<string> {
  const body = new FormData();
  if (item.path) {
    body.append("media[]", await openAsBlob(item.path, { type: item.contentType }), path.basename(item.path));
  } else {
    const url = safeUrl(item.url);
    if (!url) throw new Error("Missing media URL");
    body.append("media_urls[]", url);
  }
  const caption = item.type === "image" ? item.caption : item.description;
  if (caption) body.append(item.type === "image" ? "attrs[0][alt]" : "attrs[0][description]", caption);
  const data = await requestWordPress<{
    media?: Array<{ URL?: string; ID?: number }>;
    errors?: unknown[];
    media_errors?: unknown[];
  }>(credentials, "/media/new", { body, timeout: 120_000 });
  const result = data.media?.[0];
  const src = safeUrl(result?.URL);
  if (!src || !wordPressId(result?.ID) || data.errors?.length || data.media_errors?.length)
    throw new Error("WordPress.com did not import the media.");
  return item.type === "image"
    ? `<figure><img src="${literal(src)}" alt="${literal(caption ?? "")}" /></figure>`
    : `<figure><video controls src="${literal(src)}"></video></figure>`;
}

export class WordPressPublisher extends Publisher {
  static readonly mediaRequirement = "either" as const;
  private readonly credentials: WordPressCredentials;

  constructor(options?: PostOptionsWithCredentials) {
    super("WordPress.com", options, "wordpress");
    const credentials = options?.wordpress?.credentials;
    if (!credentials?.accessToken?.trim())
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "WordPress.com credentials are required.");
    siteUrl(credentials.siteId);
    this.credentials = credentials;
  }

  static getValidationRules(): PlatformValidationRules {
    return WORDPRESS_VALIDATION_RULES;
  }
  static validate(content: Content, options?: PostOptions["wordpress"]): ValidationResult {
    return validateContentForPlatform("wordpress", content, { wordpress: options });
  }

  async validateReadiness(content: Content): Promise<ValidationIssue[]> {
    try {
      const site = await readSite(this.credentials);
      if (
        site.capabilities?.publish_posts !== true ||
        (content.media?.length && site.capabilities.upload_files === false)
      )
        throw new PostError(
          PostErrorType.CREDENTIALS_ERROR,
          "This WordPress.com account cannot publish the selected content on this site.",
        );
      return [];
    } catch (error) {
      if (error instanceof WordPressError && error.response.status === 403)
        return [
          readinessFailure(
            "wordpress",
            new PostError(PostErrorType.CREDENTIALS_ERROR, "Reconnect a WordPress.com account with publishing access."),
          ),
        ];
      return [readinessFailure("wordpress", error)];
    }
  }

  async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const settings = options?.wordpress;
    const validation = WordPressPublisher.validate(content, settings);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, "WordPress.com content validation failed.", validation);
    const parts: string[] = [];
    if (content.text) {
      if (settings?.bodyFormat === "markdown")
        parts.push(
          parseWordPressMarkdown(content.text)
            .map((child) => renderNode(child))
            .join("\n"),
        );
      else parts.push(`<p>${literal(content.text).replaceAll(/\r?\n/gu, "<br />")}</p>`);
    }
    try {
      for (const item of content.media ?? []) parts.push(await uploadMedia(this.credentials, item));
    } catch {
      throw new PostError(
        PostErrorType.PREPARATION_ERROR,
        "WordPress.com could not import all attachments. Check the site's file types, plan and available storage. No post was submitted.",
      );
    }
    const body = new URLSearchParams({
      status: "publish",
      // Prevent Jetpack Social from forwarding this post to other networks.
      publicize: "0",
      content: parts.join("\n"),
    });
    if (settings?.title) body.set("title", literal(settings.title));
    for (const tag of settings?.tags ?? []) body.append("tags[]", tag.trim());
    try {
      const post = await requestWordPress<{ ID?: number; URL?: string; status?: string }>(
        this.credentials,
        "/posts/new?fields=ID,URL,status",
        { body, timeout: 30_000 },
      );
      const id = wordPressId(post.ID);
      if (!id || post.status !== "publish") throw new Error("Publication not confirmed");
      return { id, url: safeUrl(post.URL), error: PostErrorType.NO_ERROR };
    } catch (error) {
      if (error instanceof WordPressError) {
        const { status } = error.response;
        if (status === 401 || status === 403)
          throw new PostError(
            PostErrorType.CREDENTIALS_ERROR,
            "Reconnect a WordPress.com account with publishing access.",
          );
        if (status === 429)
          throw new PostError(PostErrorType.RATE_LIMIT_ERROR, "WordPress.com rate limit reached. Try again later.");
        if ([400, 404, 422].includes(status))
          throw new PostError(
            PostErrorType.PUBLISH_REJECTED,
            "WordPress.com rejected the post. Check the site and post settings.",
          );
      }
      throw new PostError(
        PostErrorType.API_ERROR,
        "WordPress.com did not confirm publication. Check your site before retrying.",
      );
    }
  }

  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<PostAnalytics[]> {
    return Promise.all(targets.map((target) => fetchWordPressPostAnalytics(this.credentials, target, signal)));
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    return fetchWordPressAccountAnalytics(this.credentials, signal);
  }
}
