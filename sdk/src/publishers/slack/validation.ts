import { MAX_INSPECTABLE_IMAGE_BYTES } from "../../media-types";

import type { Content, SlackOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

// Slack recommends 4,000 characters for chat.postMessage, truncates long
// messages and allows administrators to lower their workspace's file limit.
export const SLACK_MAX_BYTES = 1_000_000_000;
export const SLACK_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 4000, maxCaptionLength: 4000 },
  media: { maxCount: 10, allowsMixed: true },
  image: { maxSizeBytes: MAX_INSPECTABLE_IMAGE_BYTES },
  video: { maxSizeBytes: SLACK_MAX_BYTES },
  notes: [
    "Posts as the bot in the connected channel. Channel-wide mentions are blocked. Text messages have link previews disabled. Workspace file restrictions may apply.",
  ],
};
export function slackText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
export function validateSlackContent(content: Content, options?: SlackOptions): ValidationResult {
  const errors: ValidationIssue[] = [];
  const fail = (field: string, code: string, message: string) =>
    errors.push({ platform: "slack", severity: "error", field, code, message });
  const media = content.media ?? [];
  const text = content.text ?? "";
  if (!text.trim() && media.length === 0) fail("text", "content_required", "Add text or a file for Slack.");
  if ([...text].length > 4000) fail("text", "text_too_long", "Use up to 4,000 characters for Slack.");
  if (/@(channel|everyone|here)\b/iu.test(text) || /<!(?:channel|everyone|here|subteam\^)/iu.test(text))
    fail("text", "broadcast_mention", "Remove group and channel-wide mentions before sending to Slack.");
  if (options?.replyToId !== undefined && !/^[CG][A-Z0-9]{5,31}:\d{10,11}\.\d{6}$/u.test(options.replyToId))
    fail("replyToId", "invalid_target", "Choose a valid Slack thread root.");
  if (
    /xox[baprs]-[a-z0-9_-]{10,}/iu.test(text) ||
    media.some((file) => file.type === "image" && file.caption && /xox[baprs]-[a-z0-9_-]{10,}/iu.test(file.caption))
  )
    fail("text", "sensitive_content", "Remove Slack credentials from your message or file description.");
  if (media.length > 10) fail("media", "too_many_media", "Slack supports up to ten files in one message.");
  if (media.some((item) => item.type === "image" && (item.size ?? 0) > MAX_INSPECTABLE_IMAGE_BYTES))
    fail("media", "image_too_large", "Use images up to 32 MiB for Slack.");
  if (media.some((item) => item.type === "video" && (item.size ?? 0) > SLACK_MAX_BYTES))
    fail("media", "media_too_large", "Use Slack files up to 1 GB each.");
  if (media.some((item) => item.type === "image" && (item.caption?.length ?? 0) > 1000))
    fail("media", "caption_too_long", "Use up to 1,000 characters for Slack image descriptions.");
  if (
    options &&
    Object.keys(options).some(
      (key) => key !== "credentials" && key !== "replyToId" && options[key as keyof SlackOptions] !== undefined,
    )
  )
    fail(
      "accountOptions",
      "unsupported_option",
      "Select the connected Slack channel. Destination overrides and audience settings are unavailable.",
    );
  return { isValid: errors.length === 0, errors, warnings: [] };
}
