import { permanentLink } from "../../utils/permanent-media-link";

import type { Content, HiveOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

// Keep room for the signature and serialization under Hive's 65,536-byte transaction ceiling.
export const HIVE_MAX_BYTES = 60_000;
const MAX_MEDIA = 10;
export const HIVE_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: HIVE_MAX_BYTES, maxCaptionLength: HIVE_MAX_BYTES },
  media: { maxCount: MAX_MEDIA, allowsMixed: true },
  notes: [
    "Public permanent Markdown. Attach permanent public HTTPS media links only. Allow five minutes between posts.",
    "The title, body and metadata together must fit in 60,000 UTF-8 bytes.",
  ],
};
export const hiveBytes = (text: string) => new TextEncoder().encode(text).length;
export const hiveKeyMaterial = (text: string) => /5[HJK][1-9A-HJ-NP-Za-km-z]{49}/u.test(text);
export function hiveTitle(text: string, title?: string, hasMedia = false) {
  return (
    title?.trim() ||
    text
      .trim()
      .split(/\r?\n/u)[0]
      .replace(/^#{1,6}\s+/u, "")
      .trim() ||
    (hasMedia ? "Media" : "")
  );
}

export function isHiveMediaUrl(value?: string) {
  if (
    !value ||
    value.length > 2048 ||
    hiveKeyMaterial(value) ||
    !URL.canParse(value) ||
    !/^https:\/\//iu.test(value) ||
    /[\s<>\\?#]/u.test(value)
  )
    return false;
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    url.hostname.includes(".") &&
    !/^\d+\.\d+\.\d+\.\d+$/u.test(url.hostname) &&
    !/(?:^|\.)(?:localhost|local|internal|onion)\.?$/iu.test(url.hostname) &&
    !/\/temp(?:_|\/)/iu.test(url.pathname)
  );
}

export function hiveArticle(content: Content, settings?: HiveOptions) {
  const media = (content.media ?? []).map((file) => ({ type: file.type, url: permanentLink(file) }));
  const text = content.text ?? "";
  const title = hiveTitle(text, settings?.title, media.length > 0);
  const tags = settings?.tags ?? ["blog"];
  const links = media.map((file) => (file.type === "image" ? `![Image](<${file.url}>)` : `[Video](<${file.url}>)`));
  const body = [text, ...links].filter(Boolean).join("\n\n");
  const images = media.filter((file) => file.type === "image").map((file) => file.url);
  const metadata = JSON.stringify({
    app: "simplepost/1.0",
    format: "markdown",
    tags,
    ...(images.length > 0 && { image: images }),
  });
  return { body, title, tags, metadata };
}

export function validateHiveContent(content: Content, settings?: HiveOptions): ValidationResult {
  const errors: ValidationIssue[] = [];
  const fail = (field: string, code: string, message: string) =>
    errors.push({ platform: "hive", field, code, message, severity: "error" });
  if (settings && Object.keys(settings).some((field) => !["title", "tags", "credentials"].includes(field)))
    fail("accountOptions", "unsupported_option", "Only title and tags can be set for public Hive blog posts.");
  const media = content.media ?? [];
  if (!content.text?.trim() && media.length === 0)
    fail("text", "invalid_body", "Add text or public media to your Hive post.");
  if (media.length > MAX_MEDIA || media.some((file) => !isHiveMediaUrl(permanentLink(file))))
    fail(
      "media",
      "invalid_media",
      "Use up to ten permanent public HTTPS media URLs without query strings, credentials or fragments.",
    );
  if (settings?.title !== undefined && typeof settings.title !== "string")
    fail("title", "invalid_title", "Enter a text title for Hive.");
  const tags = settings?.tags ?? ["blog"];
  if (
    !Array.isArray(tags) ||
    tags.length === 0 ||
    tags.length > 5 ||
    new Set(tags).size !== tags.length ||
    tags.some((tag) => typeof tag !== "string" || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(tag) || tag.length > 24) ||
    /^hive-\d+$/u.test(tags[0])
  )
    fail(
      "tags",
      "invalid_tags",
      "Use one to five distinct lowercase Hive blog tags up to 24 characters. Start with a letter. Community destinations are unsupported.",
    );
  if (errors.length === 0) {
    const { body, title, metadata } = hiveArticle(content, settings);
    if (!title || hiveBytes(title) > 255 || /[\r\n]/u.test(title) || title.includes("\0"))
      fail(
        "title",
        "invalid_title",
        "Give this Hive post a one-line title of up to 255 UTF-8 bytes or shorten the first line.",
      );
    if (hiveBytes(title) + hiveBytes(body) + hiveBytes(metadata) > HIVE_MAX_BYTES || body.includes("\0"))
      fail(
        "text",
        "invalid_body",
        "Hive content and metadata together must fit in 60,000 UTF-8 bytes and contain no null characters.",
      );
    if ([body, title, metadata].some((value) => hiveKeyMaterial(value)))
      fail("text", "sensitive_content", "Remove any private key or master password from your public content.");
  }
  return { isValid: errors.length === 0, errors, warnings: [] };
}
