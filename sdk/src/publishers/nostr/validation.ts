import { permanentLink } from "../../utils/permanent-media-link";

import type { Content, NostrOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationResult } from "../../types/validation";

export const NOSTR_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 10_000 },
  media: { maxCount: 4, maxImages: 4, maxVideos: 4, allowsMixed: true },
  notes: [
    "Nostr notes are public. Use up to four durable, public HTTPS media links. Links are part of the note.",
    "SimplePost signs public notes and reactions only. Never include secret keys in a note.",
  ],
};

export const hasSecret = (text: string) =>
  /nsec1[0-9a-z]{58}|bunker:|nip46:|nostr\+walletconnect:|nostrwalletconnect:/iu.test(text);
export function noteText(content: Content) {
  return [content.text?.trim(), ...(content.media ?? []).map((media) => permanentLink(media))]
    .filter(Boolean)
    .join("\n");
}

function publicMedia(value: string | undefined) {
  if (!value || value.length > 2048 || !/^https:\/\/[^\s\\?#@]+$/iu.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    !url.port &&
    url.hostname.includes(".") &&
    !/(?:^|\.)(?:localhost|local|internal|onion|\d+)\.?$/iu.test(url.hostname)
  );
}
export function validateNostrContent(content: Content, options?: NostrOptions): ValidationResult {
  const errors: ValidationResult["errors"] = [];
  const fail = (field: string, code: string, message: string) =>
    errors.push({ platform: "nostr", field, code, severity: "error", message });
  const settings = options as Record<string, unknown> | undefined;
  if (
    settings &&
    Object.entries(settings).some(([key, value]) => value !== undefined && !["credentials", "replyToId"].includes(key))
  )
    fail(
      "accountOptions",
      "delivery_unsupported",
      "Nostr publishes only public notes. Use SimplePost drafts or scheduling to defer publication.",
    );
  if (options?.replyToId !== undefined && !/^[a-f0-9]{64}$/u.test(options.replyToId))
    fail("replyToId", "invalid_target", "Choose a valid Nostr note ID.");
  const text = noteText(content);
  if (!text) fail("text", "content_required", "Add text or a public media link.");
  if (text.length > 10_000) fail("text", "text_too_long", "Use up to 10,000 characters including links.");
  if (hasSecret(text)) fail("text", "sensitive_content", "Remove private credentials from Nostr content.");
  if ((content.media?.length ?? 0) > 4) fail("media", "too_many_media", "Use up to four Nostr attachments.");
  for (const media of content.media ?? []) {
    const alt = media.type === "image" ? media.caption : media.description;
    if (!publicMedia(permanentLink(media)))
      fail(
        "media",
        "public_url_required",
        "Nostr needs a durable public HTTPS URL without credentials or temporary query parameters.",
      );
    if (alt && (alt.length > 1024 || hasSecret(alt)))
      fail("media", "invalid_alt", "Use a public media description of up to 1,024 characters.");
    if (media.contentType && !/^(?:image|video)\/[a-z0-9.+-]+$/iu.test(media.contentType))
      fail("media", "invalid_media_type", "Choose an image or video for Nostr.");
  }
  return { isValid: errors.length === 0, errors, warnings: [] };
}
