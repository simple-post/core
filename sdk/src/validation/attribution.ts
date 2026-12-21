import { z } from "zod";

import { AttributionFields, type Content, type Platform, type PostOptions } from "../types/post";

const attributionSchema = z.object(AttributionFields);
const providers: Record<keyof typeof AttributionFields, Platform> = {
  taggedUserIds: "x",
  collaborators: "instagram",
  instagramTags: "instagram",
  facebookMentions: "facebook",
  facebookTags: "facebook",
  linkedinMentions: "linkedin",
};

export function locateMentions<T extends { name: string }>(text: string, mentions: T[] = []) {
  const ranges = mentions
    .map((mention) => {
      const { name } = mention;
      // UGC attributes and JS slices both use UTF-16 indices. Match complete names in Unicode text.
      const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
      const pattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${escaped}(?![\\p{L}\\p{M}\\p{N}_])`, "gu");
      const matches = text.matchAll(pattern);
      const first = matches.next().value;
      if (!name || !first || !matches.next().done)
        throw new Error("Include each mentioned name exactly once as a complete name in the post text.");
      return { ...mention, start: first.index, length: name.length };
    })
    .sort((a, b) => a.start - b.start);
  if (ranges.some((range, i) => i > 0 && range.start < ranges[i - 1].start + ranges[i - 1].length))
    throw new Error("Mentions cannot overlap.");
  return ranges;
}

export function attributionError(platform: Platform, content: Content, options?: PostOptions): string | undefined {
  const raw = options?.[platform];
  if (!raw) return;
  const result = attributionSchema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    return `${issue.path.join(".")}: ${issue.message}`;
  }
  const settings = result.data;
  const keys = Object.keys(settings) as (keyof typeof settings)[];
  for (const key of keys) {
    if (settings[key]?.length && providers[key] !== platform) return `${key} is supported only on ${providers[key]}.`;
  }
  const media = content.media ?? [];
  if (settings.taggedUserIds?.length && media.length === 0) return "Attach media to tag X users.";
  const regularOnly =
    (settings.collaborators?.length && "placement" in raw && raw.placement === "story") ||
    settings.facebookTags?.length ||
    settings.facebookMentions?.length;
  if (regularOnly && "placement" in raw && (raw.placement === "story" || raw.placement === "both"))
    return "Select regular post placement to use tags, mentions, or collaborator invitations.";
  if (settings.linkedinMentions?.length && media.some((m) => m.type === "document"))
    return "LinkedIn document posts do not support mentions.";
  if (settings.instagramTags?.length && "userTags" in raw && raw.userTags?.length)
    return "Use only one Instagram tagging format.";
  const handles =
    settings.instagramTags?.map((t) => t.mediaIndex + ":" + t.username.replace(/^@/u, "").toLowerCase()) ?? [];
  if (new Set(handles).size !== handles.length) return "Choose each account only once per attachment.";
  if (
    settings.instagramTags?.some(
      (t) => media[t.mediaIndex]?.type === "video" && (media.length > 1 || t.x !== undefined || t.y !== undefined),
    )
  )
    return "Tag videos only on a standalone Reel without coordinates.";
  const tags = [...(settings.instagramTags ?? []), ...(settings.facebookTags ?? [])];
  if (
    tags.some(
      (tag) =>
        tag.mediaId &&
        (media[tag.mediaIndex] as { id?: string })?.id &&
        tag.mediaId !== (media[tag.mediaIndex] as { id?: string }).id,
    )
  )
    return "A tagged attachment has changed. Select the intended attachment again.";
  if (settings.instagramTags?.some((tag) => !media[tag.mediaIndex]))
    return "Select an existing Instagram attachment for each tag.";
  const storyOnly = "placement" in raw && raw.placement === "story";
  if (
    settings.instagramTags?.some(
      (tag) =>
        (tag.x === undefined) !== (tag.y === undefined) ||
        (!storyOnly && media[tag.mediaIndex]?.type === "image" && tag.x === undefined),
    )
  )
    return "Provide both tag coordinates for Instagram images or omit both for videos and Stories.";
  if (
    settings.collaborators &&
    new Set(settings.collaborators.map((username) => username.replace(/^@/u, "").toLowerCase())).size !==
      settings.collaborators.length
  )
    return "Choose each Instagram collaborator only once.";
  if (settings.taggedUserIds && new Set(settings.taggedUserIds).size !== settings.taggedUserIds.length)
    return "Choose each tagged X account only once.";
  if (settings.facebookTags?.some((tag) => media[tag.mediaIndex]?.type !== "image"))
    return "Select an existing Facebook photo for each person tag.";
  if (settings.facebookMentions?.length && media.some((item) => item.type === "video"))
    return "Facebook Page mentions require a text or photo feed post.";
  try {
    locateMentions(content.text ?? "", settings.linkedinMentions);
    locateMentions(content.text ?? "", settings.facebookMentions);
  } catch (error) {
    return (error as Error).message;
  }
}
