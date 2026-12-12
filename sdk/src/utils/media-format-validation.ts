import { describeDisplayMessage, displayMessage, withDisplayMessage } from "../validation/display-message";

import type { MediaInspection } from "./media-inspection";
import type { Platform } from "../types/post";

// Publish API formats, rather than the broader formats accepted by native apps.
// Instagram: https://developers.facebook.com/docs/instagram-platform/content-publishing/
// LinkedIn: https://learn.microsoft.com/linkedin/marketing/community-management/shares/images-api
// X: https://docs.x.com/x-api/media/quickstart/best-practices
// TikTok: https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide
const IMAGE_FORMATS: Record<Platform, readonly string[]> = {
  peertube: [],
  vimeo: [],
  instagram: ["image/jpeg"],
  threads: ["image/jpeg", "image/png"],
  linkedin: ["image/jpeg", "image/png", "image/gif"],
  tiktok: ["image/jpeg", "image/webp"],
  x: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  facebook: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  bluesky: ["image/jpeg", "image/png", "image/webp"],
  pinterest: ["image/jpeg", "image/png"],
  telegram: ["image/jpeg", "image/png", "image/webp"],
  discord: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  github: [],
  farcaster: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  matrix: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  nostr: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  hive: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  discourse: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  lemmy: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  mastodon: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  misskey: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  steem: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  forem: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  wordpress: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  youtube: ["image/jpeg", "image/png"],
};

export function mediaFormatFailure(
  inspection: MediaInspection,
  platform: Platform,
  expectedType: "image" | "video",
): { code: string; message: string } | undefined {
  if (!inspection.contentType.startsWith(`${expectedType}/`)) {
    return describeDisplayMessage(
      {
        code: "media_type_mismatch",
        message: `This attachment was declared as ${expectedType}, but contains ${inspection.contentType}. Upload the correct file.`,
      },
      "This attachment was declared as {{expectedType}}, but contains {{value2}}. Upload the correct file.",
      { expectedType: String(expectedType), value2: String(inspection.contentType) },
    );
  }
  if (platform === "peertube" && expectedType === "image")
    return { code: "video_required", message: "PeerTube requires one video and does not accept images." };
  if (platform === "vimeo" && expectedType === "image")
    return { code: "video_required", message: "Vimeo requires one video and does not accept images." };
  if (expectedType === "image" && !IMAGE_FORMATS[platform].includes(inspection.contentType)) {
    const formats = IMAGE_FORMATS[platform].map((type) => type.replace("image/", "").toUpperCase()).join(", ");
    const format = inspection.contentType.replace("image/", "").toUpperCase();
    return withDisplayMessage(
      { code: "image_format_unsupported" },
      platform === "instagram"
        ? displayMessage(
            "Instagram does not support {{format}} images for publishing through SimplePost. Convert this image to JPEG before posting or scheduling.",
            { format },
          )
        : displayMessage(
            "{{platform}} cannot publish this {{format}} image. Upload an image in a supported format: {{formats}}.",
            { platform, format, formats },
          ),
    );
  }
  return undefined;
}
