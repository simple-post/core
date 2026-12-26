import { isThreadCapablePlatform } from "@simple-post/sdk/platform-names";

export const POST_TYPES = ["text", "image", "video", "carousel", "document", "thread"] as const;
export const METRIC_FILTERS = [
  "engagements",
  "views",
  "reach",
  "likes",
  "comments",
  "shares",
  "quotes",
  "saves",
  "clicks",
  "follows",
  "profileVisits",
] as const;
export interface PublicationFilters {
  postType?: (typeof POST_TYPES)[number];
  metric?: (typeof METRIC_FILTERS)[number];
  minimum?: number;
}

type Media = { type: string };
type Variant = { media?: Media[]; thread?: unknown[]; enabled?: boolean };
export function publicationType(
  post: { media: Media[]; accountOverrides: unknown; thread: unknown; importedNativeId: string | null },
  accountId: string,
  platform: string,
) {
  const override = (post.accountOverrides as Record<string, Variant> | null)?.[accountId];
  const variant = override?.enabled === false ? undefined : override;
  const replies = variant?.thread ?? post.thread;
  if (isThreadCapablePlatform(platform) && Array.isArray(replies) && replies.length > 0) return "thread";
  const media = variant?.media ?? post.media;
  if (media.length > 1) return "carousel";
  // External history does not necessarily include the attachments.
  return media[0]?.type ?? (post.importedNativeId ? "unknown" : "text");
}

// With totals alone, simultaneous follows and unfollows cancel out. Sum only
// observable increases/decreases. Never report these as provider event counts.
export function observedFollowerChanges(series: { followers: number }[], baseline?: number) {
  let previous = baseline;
  let increases = 0,
    decreases = 0,
    comparisons = 0;
  for (const { followers } of series) {
    if (previous !== undefined) {
      increases += Math.max(0, followers - previous);
      decreases += Math.max(0, previous - followers);
      comparisons++;
    }
    previous = followers;
  }
  return comparisons ? { increases, decreases } : null;
}

type Slot = { weekday: number; hour: number; posts: number; averageEngagements: number | null };
export function bestSlot(slots: Slot[]) {
  return (
    slots
      .filter((slot) => slot.posts >= 2 && (slot.averageEngagements ?? 0) > 0)
      .sort(
        (a, b) =>
          b.averageEngagements! - a.averageEngagements! ||
          b.posts - a.posts ||
          a.weekday - b.weekday ||
          a.hour - b.hour,
      )[0] ?? null
  );
}
