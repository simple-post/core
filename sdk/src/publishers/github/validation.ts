import type { Content } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

export const GITHUB_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 65_000 },
  media: { maxCount: 0, maxImages: 0, maxVideos: 0 },
  notes: [
    "Use GitHub Markdown. Link to durable public images in the body. The Discussions API has no file upload field.",
  ],
};
export function discussionTitle(content: Content, title?: string) {
  return (
    title?.trim() ||
    (content.text ?? "")
      .trim()
      .split(/\r?\n/u)[0]
      .replace(/^#{1,6}\s+/u, "")
      .trim()
  );
}
export function validateGitHubContent(content: Content, title?: string): ValidationResult {
  const errors: ValidationIssue[] = [];
  const error = (field: string, code: string, message: string) =>
    errors.push({ platform: "github", severity: "error", field, code, message });
  const heading = discussionTitle(content, title);
  if (!heading || heading.length > 255 || /[\r\n]/u.test(heading))
    error("title", "invalid_title", "Choose a one-line discussion title of up to 255 characters.");
  if (!content.text?.trim() || content.text.length > 65_000)
    error("text", "invalid_body", "Add a Markdown body of up to 65,000 characters.");
  if (content.media?.length)
    error(
      "media",
      "attachments_unsupported",
      "Use permanent Markdown links in GitHub Discussions. File attachments are unavailable.",
    );
  return { errors, warnings: [], isValid: errors.length === 0 };
}
