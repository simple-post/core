import type { Content, LemmyOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

const MAX_IMAGE = 20 * 1024 * 1024;
export const LEMMY_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 50_000, maxCaptionLength: 50_000 },
  media: { maxCount: 1, allowsMixed: false },
  image: { maxSizeBytes: MAX_IMAGE },
  notes: ["One link or one image per post. The first nonblank line is used as the title when omitted."],
};
export function lemmyTitle(content: Content, settings?: LemmyOptions) {
  return (
    settings?.title?.trim() ||
    (content.text ?? "")
      .trim()
      .split(/\r?\n/u)[0]
      .replace(/^#{1,6}\s+/u, "")
      .trim()
  );
}
export function validateLemmyContent(content: Content, settings?: LemmyOptions): ValidationResult {
  const errors: ValidationIssue[] = [];
  const fail = (field: string, code: string, message: string) =>
    errors.push({ platform: "lemmy", field, code, message, severity: "error" });
  const media = content.media ?? [];
  const title = lemmyTitle(content, settings);
  if ([...title].length < 3 || [...title].length > 200 || /[\r\n]/u.test(title))
    fail(
      "title",
      "invalid_title",
      "Give this Lemmy post a one-line title of 3–200 characters or use the first line of your message.",
    );
  if ([...(content.text ?? "")].length > 50_000)
    fail("text", "text_too_long", "Lemmy posts allow up to 50,000 body characters.");
  if (media.length > 1 || media.some((item) => item.type !== "image"))
    fail("media", "unsupported_media", "Attach one image or use a link for video.");
  if (media.some((item) => (item.size ?? 0) > MAX_IMAGE))
    fail("media", "media_too_large", "Use a Lemmy image up to 20 MiB.");
  const link = settings?.link;
  if (link !== undefined) {
    const url = URL.canParse(link) ? new URL(link) : null;
    if (
      !url ||
      !/^https?:\/\//iu.test(link) ||
      !url.hostname.includes(".") ||
      /(?:^|\.)(?:localhost|local|internal|onion)\.?$/iu.test(url.hostname) ||
      /^\d+\.\d+\.\d+\.\d+$/u.test(url.hostname) ||
      url.username ||
      url.password ||
      link.length > 2000
    )
      fail("link", "invalid_link", "Use a public HTTP(S) link without credentials.");
    if (media.length > 0) fail("link", "conflicting_link", "Lemmy accepts one link or one image.");
  }
  const image = media[0];
  const alt = settings?.altText ?? (image?.type === "image" ? image.caption : undefined);
  if (alt && (media.length === 0 || [...alt].length > 1500))
    fail("altText", "invalid_alt_text", "Supply up to 1,500 characters of alternative text with an image.");
  return { isValid: errors.length === 0, errors, warnings: [] };
}
