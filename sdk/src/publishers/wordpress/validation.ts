import { parseWordPressMarkdown, WORDPRESS_MAX_BODY as MAX_BODY } from "./markdown";

import type { Content, WordPressOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

// SimplePost limits. WordPress.com also applies site-specific plan and storage limits.
const MAX_MEDIA = 10;
export const WORDPRESS_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: MAX_BODY, maxCaptionLength: MAX_BODY },
  media: { maxCount: MAX_MEDIA, allowsMixed: true },
};
export function validateWordPressContent(content: Content, format?: WordPressOptions["bodyFormat"]): ValidationResult {
  const errors: ValidationIssue[] = [];
  const media = content.media ?? [];
  const text = content.text ?? "";
  const add = (code: string, field: string, message: string) =>
    errors.push({ platform: "wordpress", severity: "error", code, field, message });
  if (format !== undefined && format !== "plain" && format !== "markdown")
    add("wordpress_format_invalid", "bodyFormat", "Choose plain text or Markdown for the WordPress.com post body.");
  if (!text.trim() && media.length === 0)
    add("content_required", "text", "Add text or media to your WordPress.com post.");
  if (format === "markdown" && text.length <= MAX_BODY && text.trim() && parseWordPressMarkdown(text).length === 0)
    add(
      "wordpress_markdown_invalid",
      "text",
      "Add visible content or shorten repeated link references in the WordPress.com body.",
    );
  if (text.length > MAX_BODY)
    add("text_too_long", "text", "WordPress.com posts in SimplePost support up to 100,000 characters.");
  if (media.length > MAX_MEDIA)
    add("too_many_media", "media", "Attach up to ten images or videos to a WordPress.com post.");
  if (media.some((item) => !item.path && !/^https?:\/\//iu.test(item.url ?? "")))
    add("media_required", "media", "Each attachment needs a local file or a public HTTP(S) URL.");
  return { errors, warnings: [], isValid: errors.length === 0 };
}
