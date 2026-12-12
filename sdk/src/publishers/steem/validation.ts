import { permanentLink } from "../../utils/permanent-media-link";

import type { Content, SteemOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

// Steem transactions are capped at 64 KiB, including metadata and signatures.
const MAX_BYTES = 60_000;
const MAX_MEDIA = 10;
const bytes = (value: string) => new TextEncoder().encode(value).length;
export const STEEM_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: MAX_BYTES, maxCaptionLength: MAX_BYTES },
  media: { maxCount: MAX_MEDIA, allowsMixed: true },
  notes: [
    "Steem posts and replies are public and remain in blockchain history. Use Markdown and up to five lowercase tags. The first tag is the category.",
    "Set an optional title or use the first line. Attach permanent public HTTPS media links only. The title, body and metadata together must fit in 60,000 UTF-8 bytes.",
  ],
};

// Reject WIF and master-password shapes before placing text in a permanent record.
export function containsSteemSecret(text: string) {
  return /5[HJK][1-9A-HJ-NP-Za-km-z]{49}/u.test(text);
}

function permanentMediaUrl(value: string | undefined) {
  if (!value || value.length > 2048 || !URL.canParse(value) || !/^https:\/\//iu.test(value) || /[\s<>\\]/u.test(value))
    return false;
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    !url.hash &&
    !url.search &&
    !/\/temp(?:_|\/)/iu.test(url.pathname) &&
    url.hostname.includes(".") &&
    !/^\d+\.\d+\.\d+\.\d+$/u.test(url.hostname) &&
    !/(?:^|\.)(?:localhost|local|internal|onion)\.?$/iu.test(url.hostname)
  );
}

export function steemTitle(text: string, title?: string, hasMedia = false) {
  const firstLine = text
    .trim()
    .split(/\r?\n/u, 1)[0]
    .replace(/^#{1,6}\s+/u, "")
    .trim();
  const fallback = [...firstLine].slice(0, 60).join("");
  return title?.trim() || fallback || (hasMedia ? "Media" : "");
}

export function steemArticle(content: Content, settings?: SteemOptions) {
  const media = (content.media ?? []).map((item) => ({ ...item, url: permanentLink(item) }));
  const text = content.text?.trim() ?? "";
  const title = steemTitle(text, settings?.title, media.length > 0);
  const tags = settings?.tags?.length ? settings.tags : ["blog"];
  const links = media.map((file) => (file.type === "image" ? `![Image](<${file.url}>)` : `[Video](<${file.url}>)`));
  const body = [text, ...links].filter(Boolean).join("\n\n");
  const metadata = JSON.stringify({
    app: "simplepost/1.0",
    format: "markdown",
    tags,
    image: media.filter((file) => file.type === "image").map((file) => file.url),
  });
  return { title, body, metadata, category: tags[0] };
}

export function validateSteemContent(content: Content, settings?: SteemOptions): ValidationResult {
  const errors: ValidationIssue[] = [];
  const fail = (field: string, code: string, message: string) =>
    errors.push({ platform: "steem", field, code, message, severity: "error" });
  const media = content.media ?? [];
  if (!content.text?.trim() && media.length === 0)
    fail("text", "content_required", "Add text or public media to your Steem post.");
  if (media.length > MAX_MEDIA || media.some((file) => !permanentMediaUrl(permanentLink(file))))
    fail(
      "media",
      "invalid_media",
      "Use up to ten permanent public HTTPS media URLs without query strings, credentials or fragments.",
    );
  if (
    settings &&
    Object.keys(settings).some(
      (key) => !["title", "tags", "credentials"].includes(key) && settings[key as keyof SteemOptions] !== undefined,
    )
  )
    fail(
      "options",
      "unsupported_delivery_options",
      "Steem posts are public. Use only title and tags, and schedule or save drafts in SimplePost.",
    );
  const tags = settings?.tags;
  if (
    tags !== undefined &&
    (!Array.isArray(tags) ||
      tags.length > 5 ||
      new Set(tags).size !== tags.length ||
      tags.some((tag) => typeof tag !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(tag) || tag.length > 24))
  )
    fail(
      "tags",
      "invalid_tags",
      "Use up to five unique lowercase Steem tags, each up to 24 letters, numbers or internal hyphens.",
    );
  else if (tags?.length && /^hive-\d+$/u.test(tags[0]))
    fail("tags", "invalid_tags", "Choose a personal blog category. Steemit community destinations are unsupported.");
  if (settings?.title !== undefined && typeof settings.title !== "string")
    fail("title", "invalid_title", "Enter a text title for Steem.");
  if (errors.length === 0) {
    const { title, body, metadata } = steemArticle(content, settings);
    if (bytes(title) > 255 || /[\r\n]/u.test(title))
      fail("title", "invalid_title", "Use a single-line Steem title of at most 255 UTF-8 bytes.");
    if (bytes(title) + bytes(body) + bytes(metadata) > MAX_BYTES)
      fail("text", "text_too_long", "Steem content and metadata together must fit in 60,000 UTF-8 bytes.");
    if ([title, body, metadata].some((value) => containsSteemSecret(value)))
      fail("text", "private_key", "Remove private keys from the public Steem post.");
  }
  return { isValid: errors.length === 0, errors, warnings: [] };
}
