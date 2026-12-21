import { isThreadCapablePlatform } from "@simple-post/sdk/platform-names";

import type { DraftAccountOverridesMap, PostDraftState } from "@/components/post-draft-context";
import { normalizePlatformId } from "@/components/visual/platforms";
import { linkUtmDraftFromStored } from "@/lib/link-utm/schema";
import type { Variant } from "@/lib/workspaces/contracts";
import type { AccountOptionsMap, MediaFile, ThreadSegment } from "@/types";

import { variantMedia, workspaceFileId, workspaceFileUrl, workspaceThread } from "./media";
import { localTime, platforms, variantKey, type FileInfo, type Item } from "./types";

/**
 * A team post and the shared composer use different shapes for the same content:
 * - The composer keeps one common message, media and thread, and per-account
 *   overrides only where an account differs (the Personal model).
 * - A team post snapshot stores one complete variant per account.
 * These helpers convert between the two so team workspaces can use the Personal
 * composer unchanged and still save the snapshot that reviews and release expect.
 */

/** Structural equality for JSON values; object key order does not matter. Runs in the browser. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => sameJson(item, b[i]));
  const left = Object.entries(a).filter(([, value]) => value !== undefined);
  const right = Object.entries(b).filter(([, value]) => value !== undefined);
  return (
    left.length === right.length && left.every(([key, value]) => sameJson(value, (b as Record<string, unknown>)[key]))
  );
}

type WorkspaceAccount = {
  id: string;
  platform: string;
  platformAccountId: string;
  displayName?: string | null;
  username?: string | null;
};

function capable(platform: string) {
  return isThreadCapablePlatform(platform);
}

function fileIds(workspaceId: string, files: FileInfo[], media: MediaFile[] | undefined) {
  return (media ?? []).map((item) => workspaceFileId(workspaceId, files, item.url) ?? item.id);
}

function threadFileIds(workspaceId: string, files: FileInfo[], thread: ThreadSegment[]) {
  return thread.map((segment) => ({ message: segment.message, fileIds: fileIds(workspaceId, files, segment.media) }));
}

/** The content a variant publishes, with the absent-vs-empty differences removed. */
function content(variant: Variant) {
  return {
    caption: variant.caption,
    fileIds: variant.fileIds,
    thread: capable(variant.platform) ? (variant.thread ?? []) : [],
  };
}

function variantOptions(workspaceId: string, files: FileInfo[], variant: Variant) {
  const thumbnail = files.find((file) => file.id === variant.thumbnailFileId);
  return thumbnail ? { ...variant.options, thumbnailUrl: workspaceFileUrl(workspaceId, thumbnail) } : variant.options;
}

/** Splits a "YYYY-MM-DDTHH:mm" local time into the composer's date and time fields. */
export function splitLocalTime(value: string) {
  const [scheduledDate = "", scheduledTime = ""] = value.split("T");
  return { scheduledDate, scheduledTime };
}

/** The default plan for a new team post: tomorrow (or the chosen calendar day) about an hour from now. */
export function defaultPlannedTime(plannedDay?: Date, now = new Date()) {
  const next = new Date(now.getTime() + 3_600_000);
  const day = new Date(plannedDay ?? now.getTime() + 86_400_000);
  day.setHours(next.getHours(), next.getMinutes(), 0, 0);
  if (plannedDay && day < now && day.toDateString() === now.toDateString()) return localTime(next.toISOString());
  return localTime(day.toISOString());
}

/** Loads a saved team post into the shared composer draft. */
export function workspaceDraftFromPost(workspaceId: string, files: FileInfo[], post: Item): PostDraftState {
  const assigned = post.variants.filter((variant) => variant.accountId);
  const base = assigned[0];
  const common = base ? content(base) : { caption: "", fileIds: [], thread: [] };
  const commonThread = base ? workspaceThread(workspaceId, files, { thread: common.thread }) : [];
  const accountOverrides: DraftAccountOverridesMap = {};
  const accountOptions: AccountOptionsMap = {};

  for (const variant of assigned) {
    const accountId = variant.accountId!;
    accountOptions[accountId] = variantOptions(workspaceId, files, variant);
    const own = content(variant);
    const sameThread = !capable(variant.platform) || sameJson(own.thread, common.thread);
    if (own.caption === common.caption && sameJson(own.fileIds, common.fileIds) && sameThread) continue;
    accountOverrides[accountId] = {
      enabled: true,
      message: variant.caption,
      media: variantMedia(workspaceId, files, variant),
      ...(capable(variant.platform) ? { thread: workspaceThread(workspaceId, files, variant) } : {}),
    };
  }

  return {
    message: common.caption,
    media: variantMedia(workspaceId, files, { fileIds: common.fileIds }),
    selectedAccountIds: assigned.map((variant) => variant.accountId!),
    postingMode: "schedule",
    ...(post.plannedAt ? splitLocalTime(localTime(post.plannedAt)) : { scheduledDate: "", scheduledTime: "" }),
    accountOptions,
    accountOverrides,
    repostSettings: post.repost ?? { enabled: false, delayHours: 12 },
    linkUtm: linkUtmDraftFromStored(post.utm),
    firstComment: { enabled: false, text: "", delayMinutes: 0 },
    thread: commonThread,
    quotePostId: post.quotePostId ?? null,
    planning: {
      categoryId: post.categoryId,
      mode: post.plannedAt ? "schedule" : "draft",
      ownerId: post.ownerId,
      dueAt: post.dueAt ? localTime(post.dueAt) : "",
      baseRevision: post.revision,
    },
  };
}

/**
 * Builds the team post variants for the composer's selected accounts.
 *
 * Variants whose content did not change are returned exactly as saved, in their
 * saved order, so an unchanged edit never invalidates an approval.
 */
export function workspaceVariantsFromDraft({
  workspaceId,
  files,
  draft,
  accounts,
  previous = [],
}: {
  workspaceId: string;
  files: FileInfo[];
  draft: Pick<
    PostDraftState,
    "message" | "media" | "thread" | "selectedAccountIds" | "accountOptions" | "accountOverrides"
  >;
  accounts: WorkspaceAccount[];
  /** The saved variants. Ones without an account are kept as they are. */
  previous?: Variant[];
}): Variant[] {
  const built = draft.selectedAccountIds.flatMap((accountId): Variant[] => {
    const account = accounts.find((candidate) => candidate.id === accountId);
    const saved = previous.find((variant) => variant.accountId === accountId);
    const platform =
      platforms.find((candidate) => candidate === normalizePlatformId(account?.platform ?? "")) ?? saved?.platform;
    if (!platform || (!account && !saved)) return [];

    const override = draft.accountOverrides[accountId]?.enabled ? draft.accountOverrides[accountId] : undefined;
    const thread = capable(platform) ? (override?.thread ?? draft.thread) : [];
    const { thumbnailUrl, ...rest } = (draft.accountOptions[accountId] ?? {}) as Record<string, unknown>;
    if (platform === "facebook") delete rest.publishAt;
    const thumbnailFileId =
      typeof thumbnailUrl === "string" ? workspaceFileId(workspaceId, files, thumbnailUrl) : undefined;
    const options = (
      typeof thumbnailUrl === "string" && !thumbnailFileId ? { ...rest, thumbnailUrl } : rest
    ) as Variant["options"];
    const variant: Variant = {
      platform,
      caption: override?.message ?? draft.message,
      accountId,
      destination:
        saved?.destination ??
        (account
          ? {
              label: account.displayName || account.username || account.platformAccountId,
              platformAccountId: account.platformAccountId,
            }
          : null),
      fileIds: fileIds(workspaceId, files, override?.media ?? draft.media),
      options,
      ...(thumbnailFileId ? { thumbnailFileId } : {}),
      ...(thread.length > 0 ? { thread: threadFileIds(workspaceId, files, thread) } : {}),
    };

    const unchanged =
      saved &&
      saved.platform === variant.platform &&
      sameJson(content(saved), content(variant)) &&
      sameJson(saved.options ?? {}, variant.options) &&
      (saved.thumbnailFileId ?? null) === (variant.thumbnailFileId ?? null);
    return [unchanged ? saved : variant];
  });

  const unassigned = previous.filter((variant) => !variant.accountId);
  const order = (variant: Variant) => {
    const index = previous.findIndex((saved) => variantKey(saved) === variantKey(variant));
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...built, ...unassigned]
    .map((variant, index) => ({ variant, index }))
    .sort((a, b) => order(a.variant) - order(b.variant) || a.index - b.index)
    .map(({ variant }) => variant);
}
