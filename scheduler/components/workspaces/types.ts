import { ALL_SOCIAL_PLATFORMS, getPlatformName, normalizePlatformId } from "@/components/visual/platforms";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import type { WorkspaceColor } from "@/lib/workspaces/colors";
import type { Snapshot, Variant, WorkspaceCommand } from "@/lib/workspaces/contracts";
import type { PostAnalyticsBadge, PostingMode } from "@/types";

export function workspacePostIntent(mode: PostingMode, approver: boolean): "now" | "review" | "schedule" | undefined {
  if (mode === "draft") return;
  return mode === "schedule" && !approver ? "review" : mode;
}
export type WorkspaceIndex = {
  personal: { name: string; color: WorkspaceColor; logo?: string | null };
  workspaces: {
    id: string;
    name: string;
    icon: string;
    color: WorkspaceColor;
    logo?: string | null;
    role: string;
    canManage: boolean;
  }[];
  invites: {
    id: string;
    workspaceId: string;
    inviterEmail?: string | null;
    role: string;
    approver: boolean;
    workspace: { name: string };
  }[];
};
export type Member = {
  userId: string;
  role: string;
  approver: boolean;
  user: { name: string; email: string; image?: string | null };
};
export type Item = Snapshot & {
  id: string;
  ownerId: string | null;
  dueAt: string | null;
  stateId: string;
  revision: number;
  currentReviewId: string | null;
  deliveredAt: string | null;
  reviews: {
    id: string;
    snapshot: Snapshot;
    requestedAt: string;
    requestedBy: string;
    outcome: string | null;
    decidedAt?: string | null;
    decidedBy: string | null;
    deliveries: {
      id: string;
      status: string;
      errorMessage?: string | null;
      /** A failed delivery that certainly reached no platform, so its post can still change. */
      unsent?: boolean;
      accounts: {
        id?: string;
        publicationConfirmed?: boolean;
        success?: boolean;
        completedAt?: string;
        message?: string;
        reconnect?: boolean;
        /** The platform may already have the post, so it is never sent again automatically. */
        unknown?: boolean;
        /** The account is no longer in the workspace, so a retry cannot reach it. */
        disconnected?: boolean;
        postUrl?: string;
        analytics?: PostAnalyticsBadge;
        platform: string;
        displayName: string | null;
        username: string | null;
      }[];
    }[];
  }[];
  events: {
    id: string;
    kind: string;
    body: string;
    actorId: string;
    actorName: string;
    createdAt: string;
    reviewId: string | null;
  }[];
};
export type FileInfo = { id: string; filename: string; mime: string; size?: number | null; url?: string };
export type Workspace = {
  id: string;
  name: string;
  icon: string;
  color: WorkspaceColor;
  logo?: string | null;
  description: string;
  creatorId: string;
  member: { userId: string; role: string; approver: boolean };
  states: { id: string; name: string; kind: string; position: number }[];
  members: Member[];
  threadsScheduleMarkers?: { id: string; message: string; scheduledFor: string; handle: string; threadsUrl: string }[];
  posts: Item[];
  files: FileInfo[];
  accounts: {
    id: string;
    platform: string;
    platformAccountId: string;
    outboundMentionsEnabled?: boolean;
    profilePicture?: string | null;
    updatedAt?: string;
    displayName: string | null;
    username: string | null;
  }[];
  invites: { id: string; email: string; role: string; approver: boolean; emailSentAt?: string | null }[];
};
export type Run = (cmd: WorkspaceCommand) => Promise<boolean>;
export const platforms = ALL_SOCIAL_PLATFORMS.map(({ id }) => id as Variant["platform"]);
export const platformName = Object.fromEntries(platforms.map((platform) => [platform, getPlatformName(platform)]));
export function variantKey(variant: Pick<Variant, "accountId" | "platform">) {
  return variant.accountId ?? `draft:${variant.platform}`;
}
export function workspaceAccountForVariant(accounts: Workspace["accounts"], variant: Variant) {
  return accounts.find(
    (account) =>
      account.id === variant.accountId &&
      normalizePlatformId(account.platform) === variant.platform &&
      (!variant.destination || account.platformAccountId === variant.destination.platformAccountId),
  );
}
export function localTime(iso: string) {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export function displayDate(iso: string, locale?: string) {
  return new Date(iso).toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
export async function request<T>(copy: SourceCopy, path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  if (!response.ok && !response.headers.get("content-type")?.includes("application/json"))
    throw new Error(
      response.status === 413
        ? copy("The uploaded file is too large.")
        : copy("Workspace request failed (HTTP {{status}})", { status: response.status }),
    );
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      typeof data.error === "string"
        ? data.error
        : data.error?.message || data.message || copy("Workspace request failed"),
    );
  return data as T;
}
export const json = (data: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});

export function memberLabel(members: Member[], id: string | null, copy: SourceCopy) {
  const user = members.find((m) => m.userId === id)?.user;
  return user?.name?.trim() || user?.email || (id ? copy("Former member") : copy("Unassigned"));
}
export function canChangeDelivery(post: Item) {
  if (!post.deliveredAt) return true;
  const deliveries = post.reviews.find((review) => review.id === post.currentReviewId)?.deliveries;
  return (
    !!deliveries?.length && deliveries.every((d) => d.status === "scheduled" || (d.status === "failed" && d.unsent))
  );
}
/** Guests who act through a share link are not members; their name is only on the events they caused. */
export function reviewActorLabel(workspace: Pick<Workspace, "members">, post: Item, id: string, copy: SourceCopy) {
  const member = workspace.members.some((m) => m.userId === id);
  const name = member ? undefined : post.events.find((event) => event.actorId === id)?.actorName.trim();
  return name || memberLabel(workspace.members, id, copy);
}
export function isPublishing(post: Item) {
  return !!post.reviews
    ?.find((review) => review.id === post.currentReviewId)
    ?.deliveries.some((delivery) => delivery.status === "pending");
}
export function deliveryStatus(post: Item) {
  if (!post.deliveredAt) return "draft";
  if (post.variants.every((v) => !v.accountId)) return "published";
  const statuses = post.reviews.find((r) => r.id === post.currentReviewId)?.deliveries.map((d) => d.status) ?? [];
  if (statuses.length === 0) return "canceled";
  if (statuses.some((s) => s === "failed" || s === "partial")) return "failed";
  return statuses.every((s) => s === "published") ? "published" : "scheduled";
}
/** Refresh quickly while a post is publishing or has just become due, so its page never lags behind. */
export function teamPollInterval(posts: Item[] | undefined, now = Date.now()) {
  let interval = 30_000;
  for (const post of posts ?? []) {
    if (isPublishing(post)) return 5000;
    if (!post.plannedAt || deliveryStatus(post) !== "scheduled") continue;
    const wait = Date.parse(post.plannedAt) - now;
    if (wait > -15 * 60_000) interval = Math.min(interval, Math.max(wait, 5000));
  }
  return interval;
}

const deliveryLabels = (copy: SourceCopy) => ({
  draft: copy("Draft"),
  scheduled: copy("Scheduled"),
  published: copy("Published"),
  canceled: copy("Canceled"),
  failed: copy("Delivery needs attention"),
});

export function workspacePostStatus(
  workspace: Workspace,
  post: Item,
  snapshot: Snapshot,
  copy: SourceCopy = (source) => source,
) {
  const missingPlatforms = snapshot.variants
    .filter((variant) => !variant.destination || !workspaceAccountForVariant(workspace.accounts, variant))
    .map((variant) => variant.platform);
  const state = workspace.states.find((state) => state.id === post.stateId);
  const stage = state?.kind === "approved" ? copy("Approved") : (state?.name ?? copy("Draft"));
  const delivery = deliveryStatus(post);
  let label =
    post.reviews?.find((r) => r.id === post.currentReviewId)?.outcome === "changes"
      ? copy("Changes requested")
      : post.plannedAt && state?.kind === "draft"
        ? copy("Planned draft · Not queued")
        : stage;
  if (post.deliveredAt)
    label = post.variants.every((variant) => !variant.accountId)
      ? copy("Published outside SimplePost")
      : isPublishing(post)
        ? copy("Publishing")
        : deliveryLabels(copy)[delivery];
  return { label, missingPlatforms, timePassed: !!snapshot.plannedAt && Date.parse(snapshot.plannedAt) <= Date.now() };
}
