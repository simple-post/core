import type { Content } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

export const DISCOURSE_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 32_000, maxCaptionLength: 32_000 },
  media: { maxCount: 10, allowsMixed: true },
  notes: ["Forum-specific length, category, tagging and attachment rules also apply."],
};

export function topicTitle(content: Content, override?: string) {
  return (
    override?.trim() ||
    (content.text ?? "")
      .trim()
      .split(/\r?\n/u)[0]
      .replace(/^#{1,6}\s+/u, "")
      .trim()
  );
}

export function validateDiscourseContent(content: Content, title?: string): ValidationResult {
  const errors: ValidationIssue[] = [];
  const fail = (field: string, code: string, message: string) =>
    errors.push({ platform: "discourse", severity: "error", field, code, message });
  const media = content.media ?? [];
  if (!content.text?.trim() && media.length === 0) fail("text", "content_required", "Add text or media for the topic.");
  const heading = topicTitle(content, title);
  if (!heading || heading.length > 255 || /[\r\n]/u.test(heading))
    fail(
      "title",
      "invalid_title",
      "Give this topic a single-line title of 1–255 characters or use a shorter first line.",
    );
  if ((content.text?.length ?? 0) > 32_000)
    fail("text", "text_too_long", "Use at most 32,000 characters for this topic.");
  if (media.length > 10) fail("media", "too_many_media", "Attach up to ten files to a topic.");
  return { errors, warnings: [], isValid: errors.length === 0 };
}
