import { displayMessage, withDisplayMessage } from "../../validation/display-message";

import type { Content, Media, PostOptions } from "../../types/post";
import type { ValidationIssue } from "../../types/validation";

export type InstagramSettings = NonNullable<PostOptions["instagram"]>;

/** Fields Meta rejects on a Story container. The feed or Reel leg of "both" keeps them. */
export const INSTAGRAM_STORY_OMITTED_OPTION_KEYS = [
  "paidPartnership",
  "collaborators",
  "locationId",
  "shareToFeed",
  "coverUrl",
  "thumbOffsetMs",
  "audioName",
  "trialGraduation",
  "productTags",
  "brandedContentSponsorIds",
  "poll",
  "commentPrompt",
] as const;

export function instagramStoryLegSettings<T extends Record<string, unknown>>(settings: T): T {
  const next = { ...settings };
  for (const key of INSTAGRAM_STORY_OMITTED_OPTION_KEYS) delete next[key];
  return next;
}

export function instagramUsername(value: string): string {
  return value.trim().replace(/^@/u, "");
}

type Destination = "story" | "image" | "reel" | "carousel" | "empty";
type ContainerKind = "image" | "reel" | "carousel-child" | "carousel" | "story";

interface UserTag {
  username: string;
  x?: number;
  y?: number;
  mediaIndex?: number;
}

interface ProductTag {
  productId: string;
  x?: number;
  y?: number;
  mediaIndex?: number;
}

function destinationOf(content: Content, placement: unknown): Destination {
  if (placement === "story") return "story";
  const media = content.media ?? [];
  if (media.length > 1) return "carousel";
  if (media[0]?.type === "video") return "reel";
  if (media[0]?.type === "image") return "image";
  return "empty";
}

function issue(
  severity: "error" | "warning",
  code: string,
  field: string,
  message: ReturnType<typeof displayMessage>,
): ValidationIssue {
  return withDisplayMessage({ platform: "instagram", severity, code, field }, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function coordinate(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readUserTags(value: unknown, issues: ValidationIssue[]): UserTag[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    issues.push(
      issue(
        "error",
        "instagram_user_tags_invalid",
        "userTags",
        displayMessage("Photo tags must be a list of Instagram usernames."),
      ),
    );
    return undefined;
  }
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.username !== "string") {
      issues.push(
        issue(
          "error",
          "instagram_user_tags_invalid",
          "userTags",
          displayMessage("Each photo tag needs an Instagram username."),
        ),
      );
      return [];
    }
    const tag: UserTag = { username: entry.username };
    const x = coordinate(entry.x);
    const y = coordinate(entry.y);
    if (x !== undefined) tag.x = x;
    if (y !== undefined) tag.y = y;
    if (typeof entry.mediaIndex === "number") tag.mediaIndex = entry.mediaIndex;
    return [tag];
  });
}

function readProductTags(value: unknown, issues: ValidationIssue[]): ProductTag[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    issues.push(
      issue(
        "error",
        "instagram_product_tags_invalid",
        "productTags",
        displayMessage("Product tags must be a list of product IDs."),
      ),
    );
    return undefined;
  }
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.productId !== "string") {
      issues.push(
        issue(
          "error",
          "instagram_product_tags_invalid",
          "productTags",
          displayMessage("Each product tag needs a numeric product ID."),
        ),
      );
      return [];
    }
    const tag: ProductTag = { productId: entry.productId };
    const x = coordinate(entry.x);
    const y = coordinate(entry.y);
    if (x !== undefined) tag.x = x;
    if (y !== undefined) tag.y = y;
    if (typeof entry.mediaIndex === "number") tag.mediaIndex = entry.mediaIndex;
    return [tag];
  });
}

const FEED_ONLY = new Set([
  "collaborators",
  "locationId",
  "shareToFeed",
  "coverUrl",
  "thumbOffsetMs",
  "audioName",
  "trialGraduation",
  "productTags",
  "brandedContentSponsorIds",
  "poll",
  "commentPrompt",
]);

function fits(field: string, destination: Destination, content: Content): boolean {
  if (destination === "empty") return false;
  if (field === "aiGenerated" || field === "userTags") return true;
  if (destination === "story") return !FEED_ONLY.has(field);
  if (field === "coverUrl" || field === "audioName" || field === "trialGraduation") return destination === "reel";
  if (field === "thumbOffsetMs")
    return (
      destination === "reel" ||
      (destination === "carousel" && (content.media ?? []).some((item) => item.type === "video"))
    );
  if (field === "shareToFeed") return destination === "reel" || destination === "carousel";
  return destination === "image" || destination === "reel" || destination === "carousel";
}

function consider(
  field: string,
  present: boolean,
  destination: Destination,
  placement: unknown,
  content: Content,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
) {
  if (!present) return;
  if (!fits(field, destination, content)) {
    errors.push(
      issue(
        "error",
        destination === "story" ? "instagram_story_option_unsupported" : "instagram_option_unsupported",
        field,
        destination === "story"
          ? displayMessage(
              "Instagram Stories cannot use this setting. Remove it, or also publish the feed post or Reel.",
            )
          : displayMessage("This Instagram setting does not apply to the selected photo or video."),
      ),
    );
    return;
  }
  if (placement === "both" && !fits(field, "story", content)) {
    warnings.push(
      issue(
        "warning",
        "instagram_story_option_omitted",
        field,
        displayMessage("This Instagram setting applies to the feed post or Reel. The Story is published without it."),
      ),
    );
  }
}

function validUsername(value: string): boolean {
  return /^[A-Za-z0-9._]{1,30}$/u.test(instagramUsername(value));
}

function positionError(tag: { x?: number; y?: number }, required: boolean, issues: ValidationIssue[]) {
  const hasX = tag.x !== undefined;
  const hasY = tag.y !== undefined;
  if (hasX !== hasY || (required && (!hasX || !hasY))) {
    issues.push(
      issue(
        "error",
        "instagram_user_tag_position",
        "userTags",
        displayMessage("Feed photos need both tag positions, from 0 at the top left to 1 at the bottom right."),
      ),
    );
    return;
  }
  if ((hasX && (tag.x! < 0 || tag.x! > 1)) || (hasY && (tag.y! < 0 || tag.y! > 1))) {
    issues.push(
      issue(
        "error",
        "instagram_user_tag_position",
        "userTags",
        displayMessage("Tag positions must be between 0 and 1."),
      ),
    );
  }
}

export function validateInstagramPublishingOptions(
  content: Content,
  settings: InstagramSettings | undefined,
): { errors: ValidationIssue[]; warnings: ValidationIssue[] } {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  if (!settings) return { errors, warnings };
  const placement = settings.placement;
  const destination = destinationOf(content, placement);
  const media = content.media ?? [];
  const set = (field: string, present: boolean) =>
    consider(field, present, destination, placement, content, errors, warnings);

  const collaborators = settings.collaborators;
  if (collaborators !== undefined) {
    set("collaborators", true);
    if (!Array.isArray(collaborators) || collaborators.some((name) => typeof name !== "string")) {
      errors.push(
        issue(
          "error",
          "instagram_collaborators_invalid",
          "collaborators",
          displayMessage("Collaborators must be a list of up to 3 Instagram usernames."),
        ),
      );
    } else if (collaborators.length > 3) {
      errors.push(
        issue(
          "error",
          "instagram_collaborators_invalid",
          "collaborators",
          displayMessage("Invite at most 3 Instagram collaborators."),
        ),
      );
    } else {
      const seen = new Set<string>();
      for (const name of collaborators) {
        const username = instagramUsername(name).toLowerCase();
        if (!validUsername(name) || seen.has(username)) {
          errors.push(
            issue(
              "error",
              "instagram_collaborators_invalid",
              "collaborators",
              displayMessage("Enter each collaborator once, as an Instagram username."),
            ),
          );
          break;
        }
        seen.add(username);
      }
    }
  }

  if (settings.locationId !== undefined) {
    set("locationId", true);
    if (!/^\d+$/u.test(settings.locationId)) {
      errors.push(
        issue(
          "error",
          "instagram_location_invalid",
          "locationId",
          displayMessage("Enter the numeric Facebook Page ID of a place."),
        ),
      );
    }
  }

  const userTags = readUserTags(settings.userTags, errors);
  if (userTags) {
    set("userTags", true);
    if (userTags.length > 20) {
      errors.push(
        issue("error", "instagram_user_tags_invalid", "userTags", displayMessage("Tag at most 20 Instagram accounts.")),
      );
    }
    const seen = new Set<string>();
    for (const tag of userTags) {
      const username = instagramUsername(tag.username).toLowerCase();
      const key = `${tag.mediaIndex ?? 0}:${username}`;
      if (!validUsername(tag.username) || seen.has(key)) {
        errors.push(
          issue(
            "error",
            "instagram_user_tags_invalid",
            "userTags",
            displayMessage("Enter each tagged Instagram account once."),
          ),
        );
        break;
      }
      seen.add(key);
      switch (destination) {
        case "reel": {
          if (tag.x !== undefined || tag.y !== undefined) {
            errors.push(
              issue(
                "error",
                "instagram_user_tag_position",
                "userTags",
                displayMessage("Reel tags use the username only. Positions apply to photos and Stories."),
              ),
            );
          }
          break;
        }
        case "carousel": {
          const item = tag.mediaIndex === undefined ? undefined : media[tag.mediaIndex];
          if (!item || item.type !== "image") {
            errors.push(
              issue(
                "error",
                "instagram_user_tag_position",
                "userTags",
                displayMessage("Choose a photo in the carousel to tag. Video items cannot be tagged."),
              ),
            );
          } else positionError(tag, true, errors);
          break;
        }
        case "image": {
          positionError(tag, true, errors);
          break;
        }
        case "story": {
          positionError(tag, false, errors);
          break;
        }
        case "empty": {
          break;
        }
      }
    }
  }

  if (settings.shareToFeed !== undefined) set("shareToFeed", true);
  if (settings.coverUrl !== undefined) {
    set("coverUrl", true);
    try {
      const url = new URL(settings.coverUrl);
      if (url.protocol !== "https:") throw new Error("https");
    } catch {
      errors.push(
        issue(
          "error",
          "instagram_cover_invalid",
          "coverUrl",
          displayMessage("Use a public HTTPS image URL for the Reel cover."),
        ),
      );
    }
  }
  if (settings.thumbOffsetMs !== undefined) {
    set("thumbOffsetMs", true);
    if (!Number.isInteger(settings.thumbOffsetMs) || settings.thumbOffsetMs < 0 || settings.thumbOffsetMs > 900_000) {
      errors.push(
        issue(
          "error",
          "instagram_thumb_offset_invalid",
          "thumbOffsetMs",
          displayMessage("Choose a cover frame from 0 to 900000 milliseconds."),
        ),
      );
    }
  }
  if (settings.audioName !== undefined) {
    set("audioName", true);
    if (settings.audioName.trim().length === 0 || settings.audioName.length > 100) {
      errors.push(
        issue(
          "error",
          "instagram_audio_name_invalid",
          "audioName",
          displayMessage("Name the original audio in 100 characters or fewer."),
        ),
      );
    }
  }
  if (settings.trialGraduation !== undefined) set("trialGraduation", true);
  if (settings.aiGenerated === true) set("aiGenerated", true);

  const needsFacebookLogin =
    Boolean(settings.poll) ||
    settings.commentPrompt === true ||
    (settings.productTags?.length ?? 0) > 0 ||
    (settings.brandedContentSponsorIds?.length ?? 0) > 0;
  if (needsFacebookLogin && settings.credentials && settings.credentials.graphApi !== "facebook") {
    errors.push(
      issue(
        "error",
        "instagram_facebook_login_required",
        "accountOptions",
        displayMessage(
          "Polls, comment prompts, product tags, and brand partner IDs require Instagram connected through a Facebook Page.",
        ),
      ),
    );
  }

  const productTags = readProductTags(settings.productTags, errors);
  if (productTags) {
    set("productTags", true);
    if (productTags.length > 5) {
      errors.push(
        issue("error", "instagram_product_tags_invalid", "productTags", displayMessage("Tag at most 5 products.")),
      );
    }
    const seen = new Set<string>();
    for (const tag of productTags) {
      if (!/^\d+$/u.test(tag.productId) || seen.has(tag.productId)) {
        errors.push(
          issue(
            "error",
            "instagram_product_tags_invalid",
            "productTags",
            displayMessage("Enter each numeric product ID once."),
          ),
        );
        break;
      }
      seen.add(tag.productId);
      if ((tag.x !== undefined || tag.y !== undefined) && destination === "reel") {
        errors.push(
          issue(
            "error",
            "instagram_product_tag_position",
            "productTags",
            displayMessage("Reel product tags use the product ID only."),
          ),
        );
      }
      if (
        destination === "carousel" &&
        tag.mediaIndex !== undefined &&
        media[tag.mediaIndex]?.type === "video" &&
        (tag.x !== undefined || tag.y !== undefined)
      ) {
        errors.push(
          issue(
            "error",
            "instagram_product_tag_position",
            "productTags",
            displayMessage("Product positions apply to photos. Video items take a product ID only."),
          ),
        );
      }
    }
  }

  const sponsors = settings.brandedContentSponsorIds;
  if (sponsors !== undefined) {
    set("brandedContentSponsorIds", true);
    if (!Array.isArray(sponsors) || sponsors.length > 2 || sponsors.some((id) => !/^\d+$/u.test(id))) {
      errors.push(
        issue(
          "error",
          "instagram_sponsors_invalid",
          "brandedContentSponsorIds",
          displayMessage("Enter at most 2 numeric Instagram user IDs for brand partners."),
        ),
      );
    }
  }

  if (settings.poll && settings.commentPrompt) {
    errors.push(
      issue(
        "error",
        "instagram_caption_addon_conflict",
        "poll",
        displayMessage("Choose a caption poll or a comment prompt, not both."),
      ),
    );
  }
  if (settings.poll) {
    set("poll", true);
    const poll = settings.poll;
    if (!poll.optionA || !poll.optionB) {
      errors.push(
        issue("error", "instagram_poll_invalid", "poll", displayMessage("A caption poll needs two options.")),
      );
    }
    if (!content.text?.trim()) {
      errors.push(
        issue("error", "instagram_poll_invalid", "poll", displayMessage("A caption poll needs caption text.")),
      );
    }
    if (poll.optionD && !poll.optionC) {
      errors.push(
        issue("error", "instagram_poll_invalid", "poll", displayMessage("Add poll option C before option D.")),
      );
    }
    const payload: Record<string, string> = {};
    if (poll.optionA) payload.option_a = poll.optionA;
    if (poll.optionB) payload.option_b = poll.optionB;
    if (poll.optionC) payload.option_c = poll.optionC;
    if (poll.optionD) payload.option_d = poll.optionD;
    if (JSON.stringify(payload).length > 200) {
      errors.push(
        issue(
          "error",
          "instagram_poll_invalid",
          "poll",
          displayMessage("Shorten the poll. Instagram accepts 200 characters for the whole poll."),
        ),
      );
    }
  }
  if (settings.commentPrompt) {
    set("commentPrompt", true);
    if (!content.text?.trim()) {
      errors.push(
        issue(
          "error",
          "instagram_comment_prompt_invalid",
          "commentPrompt",
          displayMessage("A comment prompt needs caption text."),
        ),
      );
    }
  }

  return { errors, warnings };
}

function tagsFor(tags: UserTag[] | undefined, kind: ContainerKind, mediaIndex: number | undefined) {
  return (tags ?? [])
    .filter((tag) => {
      if (kind === "carousel-child") return tag.mediaIndex === mediaIndex;
      if (kind === "carousel") return false;
      return tag.mediaIndex === undefined || tag.mediaIndex === (mediaIndex ?? 0);
    })
    .map((tag) => {
      const username = instagramUsername(tag.username);
      if (kind === "reel" || tag.x === undefined || tag.y === undefined) return { username };
      return { username, x: tag.x, y: tag.y };
    });
}

function productsFor(
  tags: ProductTag[] | undefined,
  kind: ContainerKind,
  media: Media | undefined,
  mediaIndex: number | undefined,
) {
  return (tags ?? [])
    .filter((tag) => {
      if (kind === "carousel-child") return tag.mediaIndex === mediaIndex;
      if (kind === "carousel") return tag.mediaIndex === undefined;
      return tag.mediaIndex === undefined || tag.mediaIndex === (mediaIndex ?? 0);
    })
    .map((tag) => {
      const product: { product_id: string; x?: number; y?: number } = { product_id: tag.productId };
      if (media?.type === "image" && tag.x !== undefined && tag.y !== undefined) {
        product.x = tag.x;
        product.y = tag.y;
      }
      return product;
    });
}

/** Container fields Meta documents for this photo, Reel, carousel, or Story. */
export function instagramPublishingFields(
  kind: ContainerKind,
  settings: InstagramSettings | undefined,
  media?: Media,
  mediaIndex?: number,
): Record<string, unknown> {
  if (!settings) return {};
  const fields: Record<string, unknown> = {};
  const userTags = tagsFor(settings.userTags, kind, mediaIndex);
  if (userTags.length > 0 && kind !== "carousel") fields.user_tags = userTags;

  const feed = kind === "image" || kind === "reel" || kind === "carousel";
  if (feed && settings.collaborators?.length) {
    fields.collaborators = settings.collaborators.map((name) => instagramUsername(name));
  }
  if (feed && settings.locationId) fields.location_id = settings.locationId;
  if ((kind === "reel" || kind === "carousel") && settings.shareToFeed !== undefined) {
    fields.share_to_feed = settings.shareToFeed;
  }
  if (kind === "reel") {
    if (settings.coverUrl) fields.cover_url = settings.coverUrl;
    if (settings.audioName) fields.audio_name = settings.audioName.trim();
    if (settings.thumbOffsetMs !== undefined) fields.thumb_offset = settings.thumbOffsetMs;
    if (settings.trialGraduation) fields.trial_params = { graduation_strategy: settings.trialGraduation };
  }
  if (kind === "carousel-child" && media?.type === "video" && settings.thumbOffsetMs !== undefined) {
    fields.thumb_offset = settings.thumbOffsetMs;
  }
  const partnership = settings.paidPartnership === true || (settings.brandedContentSponsorIds?.length ?? 0) > 0;
  if (feed && partnership) fields.is_paid_partnership = true;
  if (feed && settings.brandedContentSponsorIds?.length) {
    fields.branded_content_sponsor_ids = settings.brandedContentSponsorIds;
  }
  if (settings.aiGenerated === true && kind !== "carousel-child") fields.is_ai_generated = true;
  const products = productsFor(settings.productTags, kind, media, mediaIndex);
  if (products.length > 0) fields.product_tags = products;
  if (feed && settings.poll?.optionA && settings.poll.optionB) {
    const poll: Record<string, string> = { option_a: settings.poll.optionA, option_b: settings.poll.optionB };
    if (settings.poll.optionC) poll.option_c = settings.poll.optionC;
    if (settings.poll.optionD) poll.option_d = settings.poll.optionD;
    fields.poll_attachment = poll;
    if (settings.poll.extended) fields.is_poll_duration_extended = true;
  }
  if (feed && settings.commentPrompt) fields.is_comment_prompt_used = true;
  return fields;
}
