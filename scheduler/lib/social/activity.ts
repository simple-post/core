import { randomUUID } from "node:crypto";

import { Feature, Prisma } from "@prisma/client";
import {
  getSocialActivityCapabilities,
  likeSocialItem,
  getInstagramAccountMention,
  listAccountMentions,
  listSocialPostComments,
  listSocialPostQuotes,
  PlatformSchema,
  replyToSocialComment,
} from "@simple-post/sdk";
import { mapPlatformName } from "@simple-post/sdk/platform-names";

import { accountsNeedingReconnect } from "@/lib/accounts/connection-summaries";
import { usesInstagramFacebookLogin, getVerifiedInstagramProfileIds } from "@/lib/accounts/instagram-facebook";
import { appSettings } from "@/lib/config/runtime";
import { engagementPlatforms, hasEngagement } from "@/lib/engagement";
import {
  hasPlatformFeature,
  intersectPlatforms,
  platformGrantWhere,
  scopedFeaturePlatforms,
} from "@/lib/feature-platforms";
import { requireSocialInbox, usersWithFeature } from "@/lib/features";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { reloadAccountSecrets, withAccountLock } from "@/lib/posting/account-lock";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";
import { youtubeUnsupported } from "@/lib/youtube/api-access";
import type { AccountPublishResult, ConnectedAccount, MediaFile } from "@/types";

import {
  enabledCommentScopes,
  mentionReadScopes,
  enabledInboxScopes,
  enabledMentionStreams,
  hasInboxScopes,
  storiesEnabled,
  telegramMentionsEnabled,
} from "./permissions";
import { ADVANCED_INBOX_KINDS } from "./schemas";
import { validateStoryTarget, checkStoryReply, sendStoryReply, storyOpen } from "./story-replies";

import type { SocialActivityAccount, SocialActivityError, SocialComment } from "@simple-post/sdk";

const MAX_REQUESTS = 24;
const MAX_AUTOMATIC_REQUESTS = 8;
const MIN_READS_PER_ACCOUNT = 3;
const MAX_MANUAL_READS_PER_ACCOUNT = 10;
// X bills for reads, so one manual check covers fewer posts there.
const MAX_MANUAL_X_READS = 5;
const RECENT_SYNC_INTERVAL_MS = 2 * 60_000;
const AUTH_RETRY_INTERVAL_MS = 30 * 60_000;
const X_SYNC_INTERVAL_MS = 5 * 60_000;
const SYNC_BUDGET_MS = 20_000;
const MAX_ACCOUNTS = 12;
const MAX_BACKGROUND_READS = 24;
const MAX_BACKGROUND_ACCOUNTS = 24;
const MAX_BACKGROUND_READS_PER_ACCOUNT = 6;
const DEFAULT_X_BACKGROUND_INTERVAL_MINUTES = 360;
const X_RECENT_PAGE_SIZE = 10;
const POSTS_PER_SNAPSHOT = 25;
const RECENT_POSTS_PER_SNAPSHOT = 5;
const AUTOMATIC_OLDER_POSTS_MS = 30 * 24 * 60 * 60_000;
const MAX_CURSOR_LENGTH = 2048;
const LEASE_MS = 8 * 60 * 1000;
const ACTION_TIMEOUT_MS = 90_000;

class InboxReconnectRequiredError extends BadRequestError {}

export type SocialActivityKind = "comment" | "reply" | "quote" | "story_reply" | "mention" | "tag";

export interface SocialInboxQuery {
  excludeYouTube?: boolean;
  actorId?: string;
  hideLinkedInMentions?: boolean;
  workspaceId?: string | null;
  kind?: SocialActivityKind;
  platform?: string;
  platforms?: string[];
  accountId?: string;
  needsReply?: boolean;
  answered?: boolean;
  cursor?: string;
  limit?: number;
}

type InboxReadPhase = "comments" | "quotes";

interface OwnedTarget {
  key: string;
  postId: string;
  accountId: string;
  nativePostId: string;
  nativeUrl?: string;
  platformData?: Record<string, unknown>;
  publishedAt?: string;
  readPhase?: InboxReadPhase;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function date(value: string | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => (character.codePointAt(0) ?? 0) < 32);
}

function isUsableNativeId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1000 && !hasControlCharacter(value);
}

export function safeNativeUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function socialAccount(account: ConnectedAccount): SocialActivityAccount {
  return {
    platform: account.platform,
    accountId: account.id,
    platformAccountId: account.platformAccountId,
    accessToken: account.accessToken,
    username: account.username ?? undefined,
    credentials: object(account.tokenMetadata),
  };
}

function targetFromResult(
  postId: string,
  account: ConnectedAccount,
  result: AccountPublishResult,
  publishedAt?: Date | null,
): OwnedTarget | null {
  if (!result.success || !isUsableNativeId(result.postId)) return null;
  const platform = account.platform.toLowerCase();
  const data = object(result.platformData);
  // TikTok's publishing API can return a task/inbox ID before a real public
  // video exists. Do not ask Display API to treat either one as a video ID.
  if (platform === "tiktok" && (data.publishMode === "draft" || data.status === "PROCESSING" || !result.postUrl))
    return null;
  return {
    key: `${account.id}:${result.postId}`,
    postId,
    accountId: account.id,
    nativePostId: result.postId,
    nativeUrl: result.postUrl,
    platformData: data,
    publishedAt: publishedAt?.toISOString(),
  };
}

function targetsFromPosts(
  posts: Array<{
    id: string;
    publishedAt: Date | null;
    accountResults: unknown;
    threadResults: unknown;
    accounts: Array<ConnectedAccount & { tokenMetadata: Prisma.JsonValue | null }>;
  }>,
  prioritizeRootReplies: boolean,
): OwnedTarget[] {
  const targets: OwnedTarget[] = [];
  const segments: OwnedTarget[] = [];
  const seen = new Set<string>();
  for (const post of posts) {
    const results = object(post.accountResults) as Record<string, AccountPublishResult>;
    const accounts = new Map(post.accounts.map((account) => [account.id, account]));
    for (const result of Object.values(results)) {
      const account = accounts.get(result.accountId);
      if (!account) continue;
      const target = targetFromResult(post.id, account, result, post.publishedAt);
      if (target && !seen.has(target.key)) {
        targets.push(target);
        seen.add(target.key);
      }
      const threadResults = object(post.threadResults)[result.accountId];
      if (!Array.isArray(threadResults)) continue;
      for (const segment of threadResults) {
        const entry = object(segment);
        if (!entry.success || !isUsableNativeId(entry.postId)) continue;
        const segmentTarget = targetFromResult(
          post.id,
          account,
          {
            ...result,
            success: true,
            postId: entry.postId,
            postUrl: typeof entry.postUrl === "string" ? entry.postUrl : result.postUrl,
            platformData: object(entry.platformData),
          },
          post.publishedAt,
        );
        if (segmentTarget && !seen.has(segmentTarget.key)) {
          (prioritizeRootReplies ? segments : targets).push(segmentTarget);
          seen.add(segmentTarget.key);
        }
      }
    }
  }
  if (!prioritizeRootReplies) return targets;

  // A Bluesky or X root read already includes replies in its thread. Give all
  // roots a turn before quote lookups and the separate segment reads.
  return [
    ...targets.map((target): OwnedTarget => ({ ...target, readPhase: "comments" })),
    ...targets.map((target): OwnedTarget => ({ ...target, readPhase: "quotes" })),
    ...segments,
  ];
}

function encodePostCursor(post: { createdAt: Date; id: string }): string {
  return Buffer.from(`${post.createdAt.toISOString()}|${post.id}`).toString("base64url");
}

function decodePostCursor(value: string | undefined): { createdAt: Date; id: string } | undefined {
  if (!value || value.length > MAX_CURSOR_LENGTH) return undefined;
  const [createdAtText, id] = Buffer.from(value, "base64url").toString("utf8").split("|");
  const createdAt = createdAtText ? new Date(createdAtText) : undefined;
  return createdAt && Number.isFinite(createdAt.getTime()) && id ? { createdAt, id } : undefined;
}

/**
 * Pull a small, keyset-paginated batch of saved posts. The resulting targets
 * are snapshot below, so a later refresh never has to rescan the whole post
 * history to resume a provider comment cursor.
 */
async function ownedTargetPage(
  userId: string,
  accountId: string,
  workspaceId: string | null,
  after: string | undefined,
  scan: "all" | "recent" | "recent-older",
  prioritizeRootReplies: boolean,
  excludeImportedX: boolean,
) {
  const recent = scan === "recent";
  const limit = scan === "all" ? POSTS_PER_SNAPSHOT : RECENT_POSTS_PER_SNAPSHOT;
  const publishedSince = scan === "recent-older" ? new Date(Date.now() - AUTOMATIC_OLDER_POSTS_MS) : undefined;
  const cursor = decodePostCursor(after);
  const posts = await prisma.post.findMany({
    where: {
      userId,
      accounts: { some: { id: accountId, userId, workspaceId } },
      ...(excludeImportedX && { importedNativeAccountId: null }),
      status: { in: ["published", "failed"] },
      accountResults: { path: [accountId, "success"], equals: true },
      // A post that failed on another network can lack a publish date.
      ...(publishedSince && {
        AND: [
          { OR: [{ publishedAt: { gte: publishedSince } }, { publishedAt: null, updatedAt: { gte: publishedSince } }] },
        ],
      }),
      ...(cursor
        ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }
        : {}),
    },
    include: { accounts: { where: { id: accountId, userId, workspaceId } } },
    orderBy: recent
      ? [{ publishedAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }, { id: "desc" }]
      : [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  const page = posts.slice(0, limit);
  const last = page.at(-1);
  return {
    targets: targetsFromPosts(page, prioritizeRootReplies),
    nextPostCursor: posts.length > limit && last ? encodePostCursor(last) : undefined,
  };
}

export async function refreshedAccount(
  userId: string,
  accountId: string,
  workspaceId: string | null,
  reason: "manual" | "background" = "manual",
): Promise<ConnectedAccount> {
  const stored = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId, workspaceId } });
  if (!stored) throw new NotFoundError("Connected account not found");
  const decrypted = decryptConnectedAccountSecrets(stored);
  const result = await withAccountLock(accountId, async () => {
    const latest = await reloadAccountSecrets(decrypted);
    return refreshConnectedAccountIfNeeded(latest, { reason });
  });
  if (result.error && result.status.state === "reauth_required") throw new InboxReconnectRequiredError(result.error);
  if (result.error) throw new BadRequestError(result.error);
  return result.account;
}

function boundedJson(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const limit = (entry: unknown, depth: number): unknown => {
    if (typeof entry === "string") return entry.slice(0, 1000);
    if (typeof entry === "number" || typeof entry === "boolean" || entry === null) return entry;
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || depth >= 2) return undefined;
    return Object.fromEntries(
      Object.entries(entry as Record<string, unknown>)
        .slice(0, 12)
        .flatMap(([key, nested]) => {
          const limited = limit(nested, depth + 1);
          return limited === undefined ? [] : [[key, limited]];
        }),
    );
  };
  const copy = limit(value, 0) as Record<string, unknown>;
  return Object.keys(copy).length > 0 ? copy : undefined;
}

function safeProviderCursor(value: string | undefined): string | undefined {
  return value && value.length <= MAX_CURSOR_LENGTH && !hasControlCharacter(value) ? value : undefined;
}

interface TargetSnapshot {
  targets: Array<
    Pick<OwnedTarget, "key" | "postId" | "nativePostId" | "nativeUrl" | "platformData" | "publishedAt" | "readPhase">
  >;
  nextPostCursor?: string;
  rootRepliesFirst?: true;
}

function targetSnapshot(value: unknown): TargetSnapshot {
  const stored = object(value);
  const rawTargets = Array.isArray(stored.targets) ? stored.targets : [];
  const targets = rawTargets.flatMap((entry) => {
    const target = object(entry);
    if (!isUsableNativeId(target.postId) || !isUsableNativeId(target.nativePostId) || typeof target.key !== "string")
      return [];
    return [
      {
        key: target.key.slice(0, 2100),
        postId: target.postId,
        nativePostId: target.nativePostId,
        nativeUrl: typeof target.nativeUrl === "string" ? safeNativeUrl(target.nativeUrl) : undefined,
        platformData: boundedJson(target.platformData),
        publishedAt: typeof target.publishedAt === "string" ? target.publishedAt : undefined,
        readPhase: target.readPhase === "comments" || target.readPhase === "quotes" ? target.readPhase : undefined,
      } satisfies TargetSnapshot["targets"][number],
    ];
  });
  return {
    targets,
    ...(stored.rootRepliesFirst === true && { rootRepliesFirst: true }),
    nextPostCursor:
      typeof stored.nextPostCursor === "string" && decodePostCursor(stored.nextPostCursor)
        ? stored.nextPostCursor
        : undefined,
  };
}

function serializeTargetSnapshot(
  targets: OwnedTarget[],
  nextPostCursor: string | undefined,
  prioritizeRootReplies: boolean,
): TargetSnapshot {
  return {
    targets: targets.map(({ key, postId, nativePostId, nativeUrl, platformData, publishedAt, readPhase }) => ({
      key,
      postId,
      nativePostId,
      nativeUrl: safeNativeUrl(nativeUrl),
      platformData: boundedJson(platformData),
      publishedAt,
      readPhase,
    })),
    nextPostCursor,
    ...(prioritizeRootReplies && { rootRepliesFirst: true }),
  };
}

function isSelf(account: ConnectedAccount, target: OwnedTarget, item: SocialComment): boolean {
  if (account.platform === "threads" && item.isOwnedByMe !== undefined)
    return item.isOwnedByMe || item.nativeId === target.nativePostId;
  const id = item.author?.id?.replace(/^urn:li:(person|organization):/, "");
  const ownId = account.platformAccountId.replace(/^urn:li:(person|organization):/, "");
  return (
    item.nativeId === target.nativePostId ||
    id === ownId ||
    (!!account.username &&
      item.author?.username?.toLowerCase().replace(/^@/, "") === account.username.toLowerCase().replace(/^@/, ""))
  );
}

function isMetaCommentPlatform(platform: string): boolean {
  return platform === "instagram" || platform === "facebook" || platform === "threads";
}

async function saveItems(
  tx: Prisma.TransactionClient,
  userId: string,
  account: ConnectedAccount,
  target: OwnedTarget,
  phase: InboxReadPhase,
  items: SocialComment[],
): Promise<void> {
  if (
    !(await tx.post.findFirst({
      where: { id: target.postId, userId, accounts: { some: { id: account.id } } },
      select: { id: true },
    }))
  )
    return;
  const platform = mapPlatformName(account.platform);
  const meta = isMetaCommentPlatform(platform);
  const recordNativeReplies = meta || platform === "x";
  const ownReplies: Array<SocialComment & { parentNativeId: string }> = [];
  const ownNativeIds: string[] = [];
  const pendingNativeIds = meta ? items.map((item) => item.nativeId).filter((id) => isUsableNativeId(id)) : [];
  const [cachedItems, sentReplies] =
    pendingNativeIds.length > 0
      ? await Promise.all([
          tx.socialActivityItem.findMany({
            where: { userId, accountId: account.id, nativeId: { in: pendingNativeIds } },
            select: { nativeId: true, author: true, isOwnActivity: true },
          }),
          tx.socialActivityReply.findMany({
            where: { userId, accountId: account.id, status: "sent", nativeReplyId: { in: pendingNativeIds } },
            select: { nativeReplyId: true },
          }),
        ])
      : [[], []];
  const cachedById = new Map(cachedItems.map((item) => [item.nativeId, item]));
  const sentIds = new Set(sentReplies.map((reply) => reply.nativeReplyId));

  for (const item of items) {
    if (!isUsableNativeId(item.nativeId)) continue;
    const cached = cachedById.get(item.nativeId);
    const currentAuthor = boundedJson(item.author);
    // A later page can contain an ID alone or omit the author entirely.
    const author = meta ? boundedJson({ ...object(cached?.author), ...currentAuthor }) : currentAuthor;
    const alreadySent = sentIds.has(item.nativeId);
    if (alreadySent || cached?.isOwnActivity || isSelf(account, target, meta ? { ...item, author } : item)) {
      if (meta) ownNativeIds.push(item.nativeId);
      const parentNativeId = item.parentNativeId;
      if (
        recordNativeReplies &&
        !alreadySent &&
        item.nativeId !== target.nativePostId &&
        isUsableNativeId(parentNativeId)
      )
        ownReplies.push({ ...item, parentNativeId });
      continue;
    }
    const kind = phase === "quotes" ? "quote" : (item.kind ?? "comment");
    const liked = item.liked === true;
    const data = {
      nativeUrl: safeNativeUrl(item.nativeUrl),
      body: item.body.slice(0, 10_000),
      author: author as Prisma.InputJsonValue | undefined,
      providerData: boundedJson(item.replyTarget) as Prisma.InputJsonValue | undefined,
      canReply: item.canReply,
      canLike: item.canLike ?? false,
      lastSeenAt: new Date(),
      ...(liked ? { liked: true, likeStatus: "sent", likeError: null } : {}),
    };
    const saved = await tx.socialActivityItem.upsert({
      where: { accountId_nativeId: { accountId: account.id, nativeId: item.nativeId } },
      create: {
        ...data,
        userId,
        accountId: account.id,
        postId: target.postId,
        platform,
        kind,
        nativeId: item.nativeId,
        nativePostId: target.nativePostId,
        sourceUrl: safeNativeUrl(target.nativeUrl),
        createdAtNative: date(item.createdAt),
        eventAt: date(item.createdAt) ?? new Date(),
      },
      update: { ...data, ...(kind === "quote" ? { kind } : {}) },
      select: { id: true, postId: true },
    });
    if (!saved.postId) {
      // Promote a previously external mention once, keeping the first verified owned source.
      await tx.socialActivityItem.updateMany({
        where: { id: saved.id, postId: null },
        data: {
          postId: target.postId,
          nativePostId: target.nativePostId,
          sourceUrl: safeNativeUrl(target.nativeUrl),
          kind,
        },
      });
    }
  }
  if (ownNativeIds.length > 0) {
    await tx.socialActivityItem.updateMany({
      where: { userId, accountId: account.id, nativeId: { in: ownNativeIds }, isOwnActivity: false },
      data: { isOwnActivity: true },
    });
  }

  // Threads returns newest first. A reply can precede its parent by several
  // pages, even across sync runs. Only reconsider hidden rows for this root.
  if (platform === "threads" && pendingNativeIds.length > 0) {
    const waiting = await tx.socialActivityItem.findMany({
      where: {
        userId,
        accountId: account.id,
        nativePostId: target.nativePostId,
        isOwnActivity: true,
        NOT: { providerData: { equals: Prisma.DbNull } },
      },
      select: { nativeId: true, providerData: true, body: true, nativeUrl: true, createdAtNative: true },
    });
    for (const row of waiting) {
      const parentNativeId = object(row.providerData).threadsParentId;
      if (typeof parentNativeId !== "string" || !pendingNativeIds.includes(parentNativeId)) continue;
      ownReplies.push({
        nativeId: row.nativeId,
        nativePostId: target.nativePostId,
        parentNativeId,
        nativeUrl: row.nativeUrl ?? undefined,
        body: row.body,
        createdAt: row.createdAtNative?.toISOString(),
        canReply: false,
      });
    }
  }

  // Keep native replies as history on the incoming item's explicit parent.
  for (const item of ownReplies) {
    const parent = await tx.socialActivityItem.findFirst({
      where: {
        userId,
        accountId: account.id,
        ...(meta && { nativePostId: target.nativePostId }),
        nativeId: item.parentNativeId,
        isOwnActivity: false,
      },
      select: { id: true },
    });
    if (!parent) {
      if (platform === "threads" && item.parentNativeId !== target.nativePostId) {
        const providerData = { threadsParentId: item.parentNativeId };
        await tx.socialActivityItem.upsert({
          where: { accountId_nativeId: { accountId: account.id, nativeId: item.nativeId } },
          create: {
            userId,
            accountId: account.id,
            postId: target.postId,
            platform,
            kind: "reply",
            nativeId: item.nativeId,
            nativePostId: target.nativePostId,
            isOwnActivity: true,
            nativeUrl: safeNativeUrl(item.nativeUrl),
            body: item.body.slice(0, 5000),
            canReply: false,
            createdAtNative: date(item.createdAt),
            eventAt: date(item.createdAt) ?? new Date(),
            providerData,
          },
          update: { isOwnActivity: true, providerData },
        });
      }
      continue;
    }
    const recorded = await tx.socialActivityReply.findFirst({
      where: { activityItemId: parent.id, nativeReplyId: item.nativeId },
      select: { id: true },
    });
    if (!recorded) {
      const idempotencyKey = `native:${platform}:${account.id}:${item.nativeId}`;
      await tx.socialActivityReply.upsert({
        where: { userId_idempotencyKey: { userId, idempotencyKey } },
        update: {},
        create: {
          userId,
          accountId: account.id,
          activityItemId: parent.id,
          idempotencyKey,
          status: "sent",
          body: item.body.slice(0, 5000),
          createdAt: date(item.createdAt) ?? undefined,
          nativeReplyId: item.nativeId,
          nativeReplyUrl: safeNativeUrl(item.nativeUrl),
        },
      });
    }
    if (platform === "threads") {
      await tx.socialActivityItem.updateMany({
        where: {
          userId,
          accountId: account.id,
          nativePostId: target.nativePostId,
          nativeId: item.nativeId,
          isOwnActivity: true,
        },
        data: { providerData: Prisma.DbNull },
      });
    }
  }
}

async function syncXLikes(
  account: ConnectedAccount,
  leaseToken: string,
  maxPages: number,
  signal: AbortSignal,
  pageSize = 100,
) {
  if (
    mapPlatformName(account.platform) !== "x" ||
    !/^\d+$/.test(account.platformAccountId) ||
    !hasInboxScopes(account.scope, ["like.read"])
  )
    return false;

  const startedAt = new Date();
  const url = new URL(`https://api.x.com/2/users/${account.platformAccountId}/liked_tweets?max_results=${pageSize}`);
  const ids = new Set<string>();
  let hadValidPage = false;
  let complete = false;
  for (let page = 0; page < maxPages; page += 1) {
    const response = await fetch(new URL(url), {
      headers: { Authorization: `Bearer ${account.accessToken}` },
      redirect: "error",
      signal,
    }).catch(() => null);
    if (!response?.ok) break;
    const payload = object(await response.json().catch(() => null));
    const meta = object(payload.meta);
    const likes = Array.isArray(payload.data) ? payload.data : [];
    if (typeof meta.result_count !== "number" || likes.length !== meta.result_count || Array.isArray(payload.errors))
      break;
    const pageIds = likes.map((like: unknown) => object(like).id).filter((id) => isUsableNativeId(id));
    if (pageIds.length !== likes.length) break;
    hadValidPage = true;
    for (const id of pageIds) ids.add(id);
    if (meta.next_token == null) {
      complete = true;
      break;
    }
    const next = typeof meta.next_token === "string" ? safeProviderCursor(meta.next_token) : undefined;
    if (!next || next === url.searchParams.get("pagination_token")) break;
    url.searchParams.set("pagination_token", next);
  }
  if (!hadValidPage) return false;
  const where = {
    accountId: account.id,
    OR: [
      { likeAttemptAt: null },
      { likeAttemptAt: { lt: startedAt }, OR: [{ likeStatus: null }, { likeStatus: { not: "pending" } }] },
    ],
  };
  return prisma.$transaction(async (tx) => {
    const lease = await tx.socialActivitySync.updateMany({
      where: { accountId: account.id, leaseToken },
      data: { leaseToken },
    });
    if (!lease.count) return false;
    await tx.socialActivityItem.updateMany({
      where: { ...where, nativeId: { in: [...ids] } },
      data: { liked: true, likeStatus: "sent", likeError: null },
    });
    // A truncated list only establishes positive matches. Give a recent
    // local write time to become visible in a complete provider response.
    if (complete) {
      await tx.socialActivityItem.updateMany({
        where: {
          ...where,
          liked: true,
          nativeId: { notIn: [...ids] },
          AND: [
            {
              OR: [
                { likeAttemptAt: null },
                { likeAttemptAt: { lt: new Date(startedAt.getTime() - ACTION_TIMEOUT_MS) } },
              ],
            },
          ],
        },
        data: { liked: false, likeStatus: null, likeError: null },
      });
    }
    return true;
  });
}

const feedAccountSelect = {
  id: true,
  platform: true,
  displayName: true,
  username: true,
  scope: true,
  platformAccountId: true,
  profilePicture: true,
  socialActivitySync: {
    select: {
      lastSyncedAt: true,
      lastAttemptAt: true,
      lastError: true,
      lastErrorCode: true,
      coverage: true,
      retryAt: true,
      targetIndex: true,
      targetSnapshot: true,
      providerCursor: true,
    },
  },
} satisfies Prisma.ConnectedAccountSelect;

function accountLabel(account: { displayName: string | null; username: string | null }) {
  return account.displayName || account.username || "Connected account";
}

/** Activity from ENGAGEMENT_ADVANCED stays out of sight wherever the grant is missing, even if it was stored earlier. */
function visibleKinds(engaged: string[]) {
  return {
    OR: [{ kind: { notIn: [...ADVANCED_INBOX_KINDS] } }, { platform: { in: engaged } }],
  } satisfies Prisma.SocialActivityItemWhereInput;
}

function mentionStatus(account: { scope: string | null }, mentionStreams: string[]) {
  return {
    mentionStreams,
    needsMentionPermission:
      mentionStreams.some((stream) => !hasInboxScopes(account.scope, mentionReadScopes(stream))) ||
      (mentionStreams.includes("linkedin") && !hasInboxScopes(account.scope, ["w_organization_social_feed"])),
  };
}

export async function getSocialInbox(userId: string, options: SocialInboxQuery = {}) {
  const actorId = options.actorId ?? userId;
  await requireSocialInbox(userId);
  if (actorId !== userId) await requireSocialInbox(actorId);
  const selected = options.platforms?.length ? options.platforms : options.platform ? [options.platform] : undefined;
  if (options.excludeYouTube && selected?.includes("youtube")) youtubeUnsupported();
  const allowedPlatforms = await scopedFeaturePlatforms(
    "SOCIAL_INBOX",
    actorId,
    userId,
    options.excludeYouTube ? PlatformSchema.options.filter((platform) => platform !== "youtube") : undefined,
  );
  const platforms = intersectPlatforms(allowedPlatforms, selected);
  const engaged = await engagementPlatforms(userId, actorId);
  const grants = new Set(
    engaged.filter(
      (s) => (!options.hideLinkedInMentions || s !== "linkedin") && (!allowedPlatforms || allowedPlatforms.includes(s)),
    ),
  );
  const streams = (p: string, id: string) => enabledMentionStreams(p, id).filter((s) => grants.has(s));
  const limit = Math.max(1, Math.min(options.limit ?? 30, 100));
  const cursor = decodePostCursor(options.cursor);
  if (options.cursor && !cursor) throw new BadRequestError("Invalid inbox cursor");
  const [items, accounts, disconnected] = await Promise.all([
    prisma.socialActivityItem.findMany({
      where: {
        userId,
        account: { workspaceId: options.workspaceId ?? null },
        isOwnActivity: false,
        kind: options.kind,
        AND: [
          { OR: [{ moderation: null }, { moderation: "hidden" }] },
          visibleKinds(engaged),
          ...(options.hideLinkedInMentions ? [{ NOT: { platform: "linkedin", kind: "mention" } }] : []),
        ],
        platform: { in: platforms },
        accountId: options.accountId,
        ...(options.answered ? { replies: { some: { status: "sent" } } } : {}),
        ...(options.needsReply
          ? {
              canReply: true,
              NOT: {
                kind: "story_reply",
                ...(storiesEnabled() ? { eventAt: { lte: new Date(Date.now() - 86_400_000) } } : {}),
              },
              replies: { none: { status: "sent" } },
            }
          : {}),
        ...(cursor
          ? { OR: [{ eventAt: { lt: cursor.createdAt } }, { eventAt: cursor.createdAt, id: { lt: cursor.id } }] }
          : {}),
      },
      include: {
        account: { select: feedAccountSelect },
        post: {
          select: {
            message: true,
            accountOverrides: true,
            media: {
              select: { id: true, type: true, url: true, thumbnailUrl: true, filename: true, size: true },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            },
            publishedAt: true,
          },
        },
        replies: { where: { status: { not: "deleted" } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 5 },
      },
      orderBy: [{ eventAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    }),
    prisma.connectedAccount.findMany({
      where: { userId, workspaceId: options.workspaceId ?? null, platform: { in: allowedPlatforms } },
      select: feedAccountSelect,
      orderBy: { id: "asc" },
    }),
    accountsNeedingReconnect({
      userId,
      workspaceId: options.workspaceId ?? null,
      platform: { in: allowedPlatforms },
    }),
  ]);
  const last = items[limit - 1];
  return {
    items: items.slice(0, limit).map((item) => {
      const reply = item.replies.find((entry) => entry.status === "sent") ?? item.replies[0];
      const override = object(object(item.post?.accountOverrides)[item.accountId]);
      const postedMessage = override.enabled === false ? undefined : override.message;
      const media =
        override.enabled !== false && Array.isArray(override.media) ? override.media : (item.post?.media ?? []);
      const sourcePreview = item.post && {
        media: media.flatMap((value: unknown) => {
          const { id, type, url, thumbnailUrl, filename, size } = object(value);
          if (typeof id !== "string" || (type !== "image" && type !== "video") || typeof url !== "string") return [];
          return [
            {
              id,
              type,
              url,
              thumbnailUrl: typeof thumbnailUrl === "string" ? thumbnailUrl : undefined,
              filename: typeof filename === "string" ? filename : "",
              size: typeof size === "number" ? size : 0,
            } satisfies MediaFile,
          ];
        }),
        profilePicture: item.account.profilePicture,
        publishedAt: item.post.publishedAt?.toISOString(),
      };
      return {
        id: item.id,
        kind: item.kind as SocialActivityKind,
        platform: item.platform,
        accountId: item.accountId,
        accountName: accountLabel(item.account),
        ...(item.platform === "instagram" &&
          item.kind === "comment" &&
          item.postId &&
          appSettings.INSTAGRAM_WEBHOOK_VERIFY_TOKEN &&
          engaged.includes("instagram") &&
          item.account.scope?.split(/[,\s]+/u).includes("instagram_business_manage_comments") && { canAutomate: true }),
        ...(item.platform === "instagram" && item.moderation === "hidden" && { hidden: true }),
        ...(item.kind === "story_reply" && { expiresAt: new Date(item.eventAt.getTime() + 86_400_000).toISOString() }),
        accountUsername: item.account.username ?? undefined,
        postId: item.postId ?? undefined,
        sourceBody: typeof postedMessage === "string" ? postedMessage : (item.post?.message ?? ""),
        sourcePreview: sourcePreview ?? undefined,
        sourceUrl: safeNativeUrl(item.sourceUrl ?? undefined),
        nativeUrl: safeNativeUrl(item.nativeUrl ?? undefined),
        body: item.body,
        createdAt: item.createdAtNative?.toISOString() ?? item.eventAt.toISOString(),
        author: item.author ? (object(item.author) as SocialComment["author"]) : undefined,
        canReply:
          item.canReply &&
          (item.kind !== "story_reply" ||
            (storyOpen(item.eventAt) &&
              (typeof object(item.providerData).viaPage !== "boolean" ||
                item.account.scope
                  ?.split(/[,\s]+/u)
                  .includes(
                    object(item.providerData).viaPage
                      ? "instagram_manage_messages"
                      : "instagram_business_manage_messages",
                  ) === true))) &&
          !(item.platform === "threads" && reply?.status === "sent") &&
          (item.platform !== "linkedin" ||
            item.kind !== "mention" ||
            hasInboxScopes(item.account.scope, ["w_organization_social_feed"])),
        canLike: item.canLike && (item.platform !== "x" || hasInboxScopes(item.account.scope, ["like.write"])),
        liked: item.liked,
        likeStatus: item.likeStatus ?? undefined,
        likeError: item.likeError ?? undefined,
        reply: reply
          ? {
              status: replyStatus(reply),
              ...(reply.createdAt && { sentAt: reply.createdAt.toISOString() }),
              ...(item.platform === "facebook" && reply.nativeReplyId && { pageReplyId: reply.id }),
              body: reply.body,
              nativeReplyUrl: safeNativeUrl(reply.nativeReplyUrl ?? undefined),
              errorMessage: reply.errorMessage ?? undefined,
            }
          : undefined,
      };
    }),
    accounts: accounts
      .filter(
        (account) =>
          supportsInbox(account.platform) ||
          streams(account.platform, account.platformAccountId).length > 0 ||
          (account.platform === "telegram" && grants.has("telegram") && telegramMentionsEnabled()),
      )
      .map((account) => ({
        id: account.id,
        platform: mapPlatformName(account.platform),
        name: accountLabel(account),
        ...(account.platform === "instagram" && grants.has("instagram") && storiesEnabled() && { storyReplies: true }),
        ...(account.platform === "facebook" &&
          hasInboxScopes(account.scope, ["pages_manage_engagement"]) && { canPublishPageComment: true }),
        canSync: supportsInbox(account.platform),
        hasMore:
          account.socialActivitySync?.lastErrorCode !== "no_tracked_posts" &&
          hasMoreInboxWork(account.socialActivitySync),
        ...(engaged.length > 0 && mentionStatus(account, streams(account.platform, account.platformAccountId))),
        needsReconnect: disconnected.has(account.id),
        needsLikePermission:
          mapPlatformName(account.platform) === "x" &&
          enabledInboxScopes("x").includes("like.read") &&
          !hasInboxScopes(account.scope, ["like.read"]),
        noTrackedPosts: account.socialActivitySync?.lastErrorCode === "no_tracked_posts",
        lastCheckedAt: account.socialActivitySync?.lastAttemptAt?.toISOString(),
        permissionUrl:
          account.socialActivitySync?.lastErrorCode !== "app_permission_required" &&
          (account.socialActivitySync?.lastErrorCode === "authentication" ||
            !hasInboxScopes(
              account.scope,
              enabledCommentScopes(mapPlatformName(account.platform), account.platformAccountId, engaged).filter(
                (scope) => scope !== "like.read",
              ),
            ))
            ? `/api/connect/${account.platform}?inboxAccountId=${encodeURIComponent(account.id)}`
            : undefined,
        lastSyncedAt: account.socialActivitySync?.lastSyncedAt?.toISOString(),
        error: account.socialActivitySync?.lastError ?? undefined,
        coverage: account.socialActivitySync?.coverage ?? undefined,
        retryAt: account.socialActivitySync?.retryAt?.toISOString(),
      })),
    nextCursor: items.length > limit && last ? encodePostCursor({ createdAt: last.eventAt, id: last.id }) : undefined,
  };
}

export type SocialInbox = Awaited<ReturnType<typeof getSocialInbox>>;
export type SocialInboxItem = SocialInbox["items"][number];

function hasMoreInboxWork(
  sync: { targetIndex: number; targetSnapshot: unknown; providerCursor: string | null } | null,
) {
  if (!sync?.targetSnapshot || !Array.isArray(object(sync.targetSnapshot).targets)) return Boolean(sync);
  const snapshot = targetSnapshot(sync.targetSnapshot);
  return Boolean(sync.providerCursor || sync.targetIndex < snapshot.targets.length || snapshot.nextPostCursor);
}

export function supportsInbox(platform: string) {
  // LinkedIn comment reads require a feed permission that our app is awaiting.
  if (mapPlatformName(platform) === "linkedin") return false;
  const capabilities = getSocialActivityCapabilities(platform);
  return capabilities.has("comments") || capabilities.has("quotes");
}

function retryAt(error: SocialActivityError) {
  if (error.code === "app_permission_required") return new Date(Date.now() + 30 * 60_000);
  if (error.code !== "rate_limited" && error.code !== "transient") return null;
  return new Date(Date.now() + Math.min(error.retryAfterSeconds ?? 60, 86_400) * 1000);
}

const syncAccountSelect = {
  id: true,
  userId: true,
  workspaceId: true,
  platform: true,
  scope: true,
  platformAccountId: true,
  socialActivitySync: { select: { lastAttemptAt: true } },
} satisfies Prisma.ConnectedAccountSelect;

type SyncAccount = Prisma.ConnectedAccountGetPayload<{ select: typeof syncAccountSelect }>;

function dueBefore(platform: string, now: Date, xIntervalMs = X_SYNC_INTERVAL_MS) {
  return new Date(now.getTime() - (mapPlatformName(platform) === "x" ? xIntervalMs : RECENT_SYNC_INTERVAL_MS));
}

// A manual retry should still work. Reconnecting clears the error and last attempt.
function authBackoffElapsed(now: Date): Prisma.SocialActivitySyncWhereInput {
  return {
    OR: [
      { lastErrorCode: null },
      { lastErrorCode: { not: "authentication" } },
      { lastAttemptAt: null },
      { lastAttemptAt: { lte: new Date(now.getTime() - AUTH_RETRY_INTERVAL_MS) } },
    ],
  };
}

function syncAvailable(now: Date, before?: Date): Prisma.SocialActivitySyncWhereInput {
  return {
    AND: [
      { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
      { OR: [{ retryAt: null }, { retryAt: { lte: now } }] },
      ...(before
        ? [{ OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lte: before } }] }, authBackoffElapsed(now)]
        : []),
    ],
  };
}

function backgroundXIntervalMinutes() {
  const value = Number(
    appSettings.SOCIAL_INBOX_BACKGROUND_X_INTERVAL_MINUTES?.trim() || DEFAULT_X_BACKGROUND_INTERVAL_MINUTES,
  );
  if (!Number.isSafeInteger(value) || value < 0 || value > 1440) return DEFAULT_X_BACKGROUND_INTERVAL_MINUTES;
  return value === 0 ? 0 : Math.max(60, value);
}

export async function runBackgroundInboxRefresh() {
  if (appSettings.SOCIAL_INBOX_BACKGROUND_REFRESH?.toLowerCase() === "false") return;
  const now = new Date();
  await processInstagramMentionDeliveries();
  const xIntervalMinutes = backgroundXIntervalMinutes();
  const xIntervalMs = xIntervalMinutes * 60_000;
  const platforms = PlatformSchema.options.filter((platform) => platform !== "x" && supportsInbox(platform));
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      user: usersWithFeature(Feature.SOCIAL_INBOX),
      credentialRefreshBlockedAt: null,
      posts: { some: { status: { in: ["published", "failed"] } } },
      AND: [
        { OR: platformGrantWhere("SOCIAL_INBOX") },
        {
          OR: [{ workspaceId: null }, { user: usersWithFeature(Feature.TEAM_WORKSPACES) }],
        },
        {
          OR: [
            {
              platform: { in: platforms },
              OR: [
                { socialActivitySync: null },
                { socialActivitySync: { is: syncAvailable(now, new Date(now.getTime() - RECENT_SYNC_INTERVAL_MS)) } },
              ],
            },
            ...(xIntervalMinutes === 0
              ? []
              : [
                  {
                    platform: { in: ["x", "twitter"] },
                    OR: [
                      { socialActivitySync: null },
                      { socialActivitySync: { is: syncAvailable(now, dueBefore("x", now, xIntervalMs)) } },
                    ],
                  },
                ]),
          ],
        },
      ],
    },
    orderBy: [{ socialActivitySync: { lastAttemptAt: { sort: "asc", nulls: "first" } } }, { id: "asc" }],
    select: {
      ...syncAccountSelect,
      workspace: { select: { creatorId: true, members: { where: { role: "Admin" }, select: { userId: true } } } },
    },
    take: MAX_BACKGROUND_ACCOUNTS,
  });
  const eligible = accounts.filter(
    ({ userId, workspace }) =>
      !workspace || (workspace.creatorId === userId && workspace.members.some((member) => member.userId === userId)),
  );
  return refreshInboxAccounts(eligible, { automatic: true, background: true, xIntervalMs });
}

export async function refreshSocialInbox(
  userId: string,
  options: {
    reset?: boolean;
    excludeYouTube?: boolean;
    actorId?: string;
    hideLinkedInMentions?: boolean;
    mentions?: boolean;
    platform?: string;
    platforms?: string[];
    automatic?: boolean;
    workspaceId?: string | null;
  } = {},
) {
  const actorId = options.actorId ?? userId;
  await requireSocialInbox(actorId);
  const now = new Date();
  const workspaceId = options.workspaceId ?? null;
  const selected = options.platforms?.length ? options.platforms : options.platform ? [options.platform] : undefined;
  if (options.excludeYouTube && selected?.includes("youtube")) youtubeUnsupported();
  const platforms = await scopedFeaturePlatforms(
    "SOCIAL_INBOX",
    actorId,
    userId,
    selected ??
      (options.excludeYouTube ? PlatformSchema.options.filter((platform) => platform !== "youtube") : undefined),
  );
  const ownerGrants = options.mentions ? await engagementPlatforms(userId, actorId) : [];
  const streams = options.mentions
    ? ownerGrants.filter(
        (s) =>
          (s !== "linkedin" || (!options.hideLinkedInMentions && actorId === userId && !options.excludeYouTube)) &&
          (!platforms || platforms.includes(s)),
      )
    : [];
  if (options.mentions && streams.length === 0) return { accounts: [], hasMore: false };
  const connected = await prisma.connectedAccount.findMany({
    where: {
      userId,
      workspaceId,
      platform: { in: options.mentions ? streams.map((s) => (s === "instagram" ? "facebook" : s)) : platforms },
      // Exclude cooling accounts before applying the per-request account limit.
      ...(options.automatic
        ? { OR: [{ socialActivitySync: null }, { socialActivitySync: { is: authBackoffElapsed(now) } }] }
        : {}),
    },
    select: syncAccountSelect,
  });
  if (options.mentions) {
    if (streams.includes("instagram")) await processInstagramMentionDeliveries(connected.map((account) => account.id));
    return refreshMentionAccounts(connected, streams, options.automatic);
  }
  const accounts = connected
    .filter((account) => supportsInbox(account.platform))
    .filter(
      (account) =>
        !options.automatic ||
        !account.socialActivitySync?.lastAttemptAt ||
        account.socialActivitySync.lastAttemptAt <= dueBefore(account.platform, now),
    )
    .sort(
      (a, b) =>
        (a.socialActivitySync?.lastAttemptAt?.getTime() ?? 0) - (b.socialActivitySync?.lastAttemptAt?.getTime() ?? 0) ||
        a.id.localeCompare(b.id),
    );
  const batch = accounts.slice(0, MAX_ACCOUNTS);
  // Items can be older than the first inbox page, so tell a person who asked for the check what it found.
  const countItems = () =>
    prisma.socialActivityItem.count({
      where: { userId, accountId: { in: batch.map((account) => account.id) }, isOwnActivity: false },
    });
  const itemsBefore = options.automatic ? undefined : await countItems();
  const result = await refreshInboxAccounts(batch, {
    automatic: options.automatic,
    reset: options.reset,
    focusedPlatform: selected?.length === 1,
  });
  return {
    ...result,
    hasMore: result.hasMore || accounts.length > MAX_ACCOUNTS,
    ...(itemsBefore !== undefined && { newItems: Math.max(0, (await countItems()) - itemsBefore) }),
  };
}

type MentionAccount = Pick<SyncAccount, "id" | "userId" | "workspaceId" | "platform" | "platformAccountId">;

async function insertMentions(
  tx: Prisma.TransactionClient,
  account: MentionAccount,
  stream: string,
  items: SocialComment[],
) {
  const valid = items.filter(
    (item) =>
      isUsableNativeId(item.nativeId) &&
      isUsableNativeId(item.nativePostId) &&
      item.author?.id !== account.platformAccountId,
  );
  if (valid.length === 0) return;
  await tx.socialActivityItem.createMany({
    data: valid.map((item) => ({
      userId: account.userId,
      accountId: account.id,
      platform: stream,
      kind: item.kind ?? "mention",
      nativeId: item.nativeId,
      nativePostId: item.nativePostId,
      nativeUrl: safeNativeUrl(item.nativeUrl),
      body: item.body.slice(0, 10_000),
      author: boundedJson(item.author) as Prisma.InputJsonValue | undefined,
      providerData: boundedJson(item.replyTarget) as Prisma.InputJsonValue | undefined,
      canReply: item.canReply,
      canLike: item.canLike ?? false,
      eventAt: date(item.createdAt) ?? new Date(),
      createdAtNative: date(item.createdAt),
    })),
    // A reply discovered through both feeds keeps its existing actions and owned post association.
    skipDuplicates: true,
  });
}

export async function receiveTelegramMention(accountId: string, update: unknown) {
  if (!telegramMentionsEnabled()) return;
  const account = await prisma.connectedAccount.findFirst({
    where: {
      id: accountId,
      platform: "telegram",
      user: usersWithFeature(Feature.SOCIAL_INBOX),
      OR: [{ workspaceId: null }, { user: usersWithFeature(Feature.TEAM_WORKSPACES) }],
    },
    select: { ...syncAccountSelect, username: true },
  });
  if (
    !account?.username ||
    !(await hasPlatformFeature(account.userId, "SOCIAL_INBOX", "telegram")) ||
    !(await hasEngagement("telegram", account.userId))
  )
    return;
  const message = object(object(update).channel_post ?? object(update).message);
  const chat = object(message.chat);
  // Only public posts with a Telegram entity naming the connected channel are eligible.
  if (
    !["supergroup", "channel"].includes(String(chat.type)) ||
    typeof chat.username !== "string" ||
    !/^[a-z0-9_]{5,32}$/iu.test(chat.username) ||
    !Number.isSafeInteger(chat.id) ||
    String(chat.id) === account.platformAccountId ||
    !Number.isSafeInteger(message.message_id)
  )
    return;
  const caption = typeof message.text !== "string";
  const body = caption ? message.caption : message.text;
  const entities = caption ? message.caption_entities : message.entities;
  if (typeof body !== "string" || !Array.isArray(entities)) return;
  const handle = "@" + account.username.replace(/^@/u, "").toLowerCase();
  if (
    !entities.some((entry) => {
      const { type, offset, length } = object(entry);
      return (
        type === "mention" &&
        typeof offset === "number" &&
        Number.isSafeInteger(offset) &&
        offset >= 0 &&
        length === handle.length &&
        body.slice(offset, offset + handle.length).toLowerCase() === handle
      );
    })
  )
    return;
  const nativeId = String(chat.id) + ":" + String(message.message_id);
  const publicUsername = chat.username;
  const timestamp = typeof message.date === "number" ? new Date(message.date * 1000) : undefined;
  await prisma.$transaction((tx) =>
    insertMentions(tx, account, "telegram", [
      {
        nativeId,
        nativePostId: nativeId,
        kind: "mention",
        body,
        canReply: false,
        createdAt: timestamp && Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : undefined,
        nativeUrl: "https://t.me/" + chat.username + "/" + String(message.message_id),
        author: { username: publicUsername },
      },
    ]),
  );
}

const eligibleMentionOwner = () => ({
  // The connected account is a Facebook Page, so both grants are checked for Instagram here.
  AND: [Feature.SOCIAL_INBOX, Feature.ENGAGEMENT_ADVANCED].flatMap((feature) => [
    { user: usersWithFeature(feature) },
    { user: { features: { none: { feature, restrictPlatforms: true, NOT: { platforms: { has: "instagram" } } } } } },
  ]),
  OR: [{ workspaceId: null }, { user: usersWithFeature(Feature.TEAM_WORKSPACES) }],
});

export async function receiveInstagramMention(igId: string, mediaId: string, commentId?: string) {
  if (!enabledMentionStreams("facebook", "").includes("instagram")) return;
  const connections = await prisma.socialMentionSync.findMany({
    where: {
      stream: "instagram",
      managedInstagramId: igId,
      account: { platform: "facebook", ...eligibleMentionOwner() },
    },
    select: { accountId: true },
  });
  if (connections.length > 0)
    await prisma.instagramMentionDelivery.createMany({
      data: connections.map(({ accountId }) => ({ accountId, instagramId: igId, mediaId, commentId: commentId ?? "" })),
      skipDuplicates: true,
    });
}

async function processInstagramMentionDeliveries(accountIds?: string[]) {
  if (!enabledMentionStreams("facebook", "").includes("instagram")) return;
  const now = new Date();
  const accountFilter = accountIds ? { accountId: { in: accountIds } } : {};
  // Keep failed deliveries observable for two days; no third-party content is stored in this queue.
  await prisma.instagramMentionDelivery.deleteMany({
    where: { ...accountFilter, attempts: { gte: 8 }, receivedAt: { lt: new Date(now.getTime() - 2 * 86_400_000) } },
  });
  const pending = await prisma.instagramMentionDelivery.findMany({
    where: { ...accountFilter, account: eligibleMentionOwner(), nextAttemptAt: { lte: now }, attempts: { lt: 8 } },
    orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
    take: accountIds ? 8 : 100,
    include: { account: { select: syncAccountSelect } },
  });
  const deadline = Date.now() + SYNC_BUDGET_MS;
  for (const delivery of pending) {
    if (Date.now() >= deadline) break;
    const { id, account, instagramId, mediaId, commentId } = delivery;
    const attempts = delivery.attempts + 1;
    const claim = await prisma.instagramMentionDelivery.updateMany({
      where: { id, attempts: delivery.attempts, nextAttemptAt: { lte: now }, account: eligibleMentionOwner() },
      data: { attempts, nextAttemptAt: new Date(Date.now() + 120_000 * 2 ** Math.min(attempts - 1, 6)) },
    });
    if (!claim.count) continue;
    try {
      const existing = await prisma.socialActivityItem.findUnique({
        where: { accountId_nativeId: { accountId: account.id, nativeId: "ig-mention:" + (commentId || mediaId) } },
        select: { id: true },
      });
      if (existing) {
        await prisma.instagramMentionDelivery.deleteMany({ where: { id, attempts } });
        continue;
      }
      const credentials = await refreshedAccount(account.userId, account.id, account.workspaceId);
      const result = await getInstagramAccountMention(
        socialAccount(credentials),
        instagramId,
        mediaId,
        commentId || undefined,
      );
      if (!result.ok && result.error.code !== "not_found") {
        await prisma.instagramMentionDelivery.updateMany({
          where: { id, attempts },
          data: {
            lastError: result.error.code,
            ...(["permission_required", "app_permission_required", "authentication", "invalid_request"].includes(
              result.error.code,
            )
              ? { attempts: 8 }
              : {}),
            ...(result.error.retryAfterSeconds
              ? { nextAttemptAt: new Date(Date.now() + Math.min(result.error.retryAfterSeconds, 86_400) * 1000) }
              : {}),
          },
        });
        continue;
      }
      await prisma.$transaction(async (tx) => {
        const acknowledged = await tx.instagramMentionDelivery.deleteMany({
          where: {
            id,
            attempts,
            account: { userId: account.userId, workspaceId: account.workspaceId, ...eligibleMentionOwner() },
          },
        });
        if (acknowledged.count && result.ok && result.data)
          await insertMentions(tx, account, "instagram", [result.data]);
      });
    } catch (error) {
      await prisma.instagramMentionDelivery.updateMany({
        where: { id, attempts },
        data: {
          lastError: "connection_unavailable",
          ...(error instanceof InboxReconnectRequiredError ? { attempts: 8 } : {}),
        },
      });
    }
  }
}

async function refreshMentionAccounts(accounts: SyncAccount[], platforms: string[], automatic = false) {
  const statuses: { accountId: string; platform: string; processed: number; hasMore: boolean; error?: string }[] = [];
  let reads = 0;
  let more = false;
  const deadline = Date.now() + SYNC_BUDGET_MS;
  for (const account of accounts) {
    for (const stream of enabledMentionStreams(account.platform, account.platformAccountId)) {
      if (platforms.length > 0 && !platforms.includes(stream)) continue;
      if (automatic && (stream === "x" || stream === "linkedin")) continue;
      if (!hasInboxScopes(account.scope, mentionReadScopes(stream))) {
        if (!automatic)
          statuses.push({
            accountId: account.id,
            platform: stream,
            processed: 0,
            hasMore: false,
            error: "Reconnect the account to grant mention permissions.",
          });
        continue;
      }
      if (reads >= MAX_REQUESTS || Date.now() >= deadline) {
        more = true;
        break;
      }
      const key = { accountId: account.id, stream };
      const unique = { accountId_stream: key };
      const now = new Date();
      const claim = randomUUID();
      const scope = { account: { userId: account.userId, workspaceId: account.workspaceId } };
      try {
        await prisma.socialMentionSync.createMany({ data: key, skipDuplicates: true });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") continue;
        throw error;
      }
      // Concurrent, failed and manually reset refreshes share the same spend limit.
      const cooldown = stream === "x" ? 6 * 60 * 60_000 : automatic ? 15 * 60_000 : 60_000;
      const owned = await prisma.socialMentionSync.updateMany({
        where: { ...key, ...scope, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        data: { claim, nextAttemptAt: new Date(now.getTime() + cooldown) },
      });
      if (!owned.count) continue;
      const state = await prisma.socialMentionSync.findUnique({ where: unique });
      if (!state || state.claim !== claim) continue;
      reads++;
      const status = {
        accountId: account.id,
        platform: stream,
        processed: 0,
        hasMore: false,
        error: undefined as string | undefined,
      };
      statuses.push(status);
      try {
        const credentials = await refreshedAccount(account.userId, account.id, account.workspaceId);
        const result = await listAccountMentions(socialAccount(credentials), {
          cursor: state.cursor ?? undefined,
          sinceId: stream === "x" ? (state.head ?? undefined) : undefined,
          limit: stream === "x" ? 10 : 50,
          instagramTags: stream === "instagram",
        });
        if (!result.ok) {
          status.error = result.error.message;
          const retry = retryAt(result.error);
          await prisma.socialMentionSync.updateMany({
            where: { ...key, ...scope, claim },
            data: {
              ...(state.cursor && result.error.code === "invalid_request"
                ? { cursor: null, pendingHead: null, drainPages: 0 }
                : {}),
              ...(retry && retry.getTime() > now.getTime() + cooldown ? { nextAttemptAt: retry } : {}),
            },
          });
          continue;
        }
        let subscribedId = state.managedInstagramId;
        if (
          stream === "instagram" &&
          result.data.managedInstagramId &&
          result.data.managedInstagramId !== state.managedInstagramId
        ) {
          subscribedId = result.data.managedInstagramId;
          if (appSettings.INSTAGRAM_WEBHOOK_VERIFY_TOKEN) {
            try {
              await subscribePageFeed(credentials.accessToken);
            } catch {
              subscribedId = null;
              status.error = "Could not subscribe to Instagram mentions. Check the connection and permissions.";
            }
          }
        }
        const items = result.data.data;
        const previous = items.findIndex((item) => item.nativeId === state.head);
        // Initial sync bootstraps the newest page. Later refreshes drain the interval to the previous head.
        const cursor =
          state.head && previous === -1 && (stream === "x" || state.drainPages < 4)
            ? safeProviderCursor(result.data.nextCursor)
            : undefined;
        const head = state.pendingHead ?? items[0]?.nativeId ?? state.head;
        await prisma.$transaction(async (tx) => {
          const locked = await tx.socialMentionSync.updateMany({
            where: { ...key, ...scope, claim },
            data: {
              cursor: cursor ?? null,
              drainPages: cursor ? state.drainPages + 1 : 0,
              ...(cursor && stream !== "x" && !automatic ? { nextAttemptAt: null } : {}),
              pendingHead: cursor ? head : null,
              head: cursor ? state.head : head,
              claim: null,
              ...(stream === "instagram"
                ? { managedInstagramId: result.data.managedInstagramId ? subscribedId : null }
                : {}),
            },
          });
          if (!locked.count) return;
          const received = previous < 0 ? items : items.slice(0, previous);
          await insertMentions(tx, account, stream, received);
          status.processed = received.length;
          status.hasMore = Boolean(cursor) && stream !== "x" && !automatic;
        });
      } catch {
        status.error = "Could not refresh account mentions. Check the connection and permissions.";
      }
    }
  }
  return { accounts: statuses, hasMore: more || statuses.some((status) => status.hasMore) };
}

async function refreshInboxAccounts(
  accounts: SyncAccount[],
  options: {
    automatic?: boolean;
    reset?: boolean;
    background?: boolean;
    xIntervalMs?: number;
    focusedPlatform?: boolean;
  },
) {
  let remaining = options.background ? MAX_BACKGROUND_READS : options.automatic ? MAX_AUTOMATIC_REQUESTS : MAX_REQUESTS;
  const manualReadLimit = Math.min(
    MAX_MANUAL_READS_PER_ACCOUNT,
    Math.max(MIN_READS_PER_ACCOUNT, Math.floor(MAX_REQUESTS / Math.max(1, accounts.length))),
  );
  const deadline = Date.now() + SYNC_BUDGET_MS;
  const statuses: { accountId: string; platform: string; processed: number; hasMore: boolean; error?: string }[] = [];
  for (const account of accounts) {
    if (remaining <= 0 || Date.now() >= deadline) break;
    const { id: accountId, userId, workspaceId } = account;
    const token = randomUUID();
    const now = new Date();
    if (!account.socialActivitySync) {
      try {
        await prisma.socialActivitySync.createMany({ data: { accountId }, skipDuplicates: true });
      } catch (error) {
        // The connection can be deleted between selection and the first sync.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") continue;
        throw error;
      }
    }
    const before = options.automatic ? dueBefore(account.platform, now, options.xIntervalMs) : undefined;
    const claim = await prisma.socialActivitySync.updateMany({
      where: { accountId, account: { userId, workspaceId }, ...syncAvailable(now, before) },
      data: { leaseToken: token, leaseUntil: new Date(now.getTime() + LEASE_MS), lastAttemptAt: now },
    });
    if (!claim.count) continue;
    const sync = await prisma.socialActivitySync.findUnique({ where: { accountId } });
    if (!sync) continue;
    const persistedSnapshot = object(sync.targetSnapshot);
    const recent = object(persistedSnapshot.recent);
    const snapshot = options.automatic ? recent.snapshot : sync.targetSnapshot;
    const hasSnapshot = Array.isArray(object(snapshot).targets);
    let stored = targetSnapshot(snapshot);
    let index = options.automatic ? Number(recent.index ?? 0) : sync.targetIndex;
    let cursor = options.automatic
      ? safeProviderCursor(typeof recent.cursor === "string" ? recent.cursor : undefined)
      : (sync.providerCursor ?? undefined);
    let phase: InboxReadPhase = (options.automatic ? recent.phase : sync.phase) === "quotes" ? "quotes" : "comments";
    // Automatic checks alternate between the newest posts and a batch of older ones.
    let older = recent.older === true;
    let olderPostCursor = typeof recent.olderPostCursor === "string" ? recent.olderPostCursor : undefined;
    let processed = 0;
    let attempted = 0;
    let failure: string | undefined;

    // Keep recent polling independent of the manual older-post scan. A
    // recent pass resumes across ticks and starts over only after it finishes.
    function syncProgress(): Prisma.SocialActivitySyncUpdateManyMutationInput {
      if (options.automatic) {
        return {
          targetSnapshot: {
            ...persistedSnapshot,
            recent: { snapshot: stored, index, cursor: cursor ?? null, phase, older, olderPostCursor },
          } as unknown as Prisma.InputJsonValue,
        };
      }
      return {
        targetSnapshot: { ...stored, recent } as unknown as Prisma.InputJsonValue,
        targetIndex: index,
        providerCursor: cursor ?? null,
        phase,
      };
    }

    try {
      const capabilities = getSocialActivityCapabilities(account.platform);
      const isX = mapPlatformName(account.platform) === "x";
      // Bluesky and X look up quotes separately from replies.
      const prioritizeRootReplies = capabilities.has("comments") && capabilities.has("quotes");
      // Replace automatic plans saved in the old order once so requests already
      // in the queue do not keep it until a whole pass completes.
      const startRecent =
        options.reset ||
        (options.automatic && (index >= stored.targets.length || (prioritizeRootReplies && !stored.rootRepliesFirst)));
      if (startRecent || !hasSnapshot || index >= stored.targets.length) {
        const after = startRecent ? undefined : stored.nextPostCursor;
        if (startRecent || !hasSnapshot || after) {
          const readPage = (scan: "all" | "recent" | "recent-older", postCursor?: string) =>
            ownedTargetPage(userId, accountId, workspaceId, postCursor, scan, prioritizeRootReplies, isX);
          if (options.automatic) {
            const finishedNewest =
              !options.reset && hasSnapshot && !older && stored.targets.length > 0 && index >= stored.targets.length;
            const newestKeys = new Set(stored.targets.map((target) => target.key));
            older = false;
            // X bills for reads, so its older posts wait for a manual check.
            if (finishedNewest && !isX) {
              const page = await readPage("recent-older", olderPostCursor);
              olderPostCursor = page.nextPostCursor;
              // Replies are the common case. Quotes stay with the newest posts and manual checks.
              const targets = page.targets.filter(
                (target) => !newestKeys.has(target.key) && (!prioritizeRootReplies || target.readPhase === "comments"),
              );
              if (targets.length > 0) {
                older = true;
                stored = serializeTargetSnapshot(targets, undefined, prioritizeRootReplies);
              }
            }
            if (!older) {
              const page = await readPage("recent");
              stored = serializeTargetSnapshot(page.targets, undefined, prioritizeRootReplies);
            }
          } else {
            const page = await readPage("all", after);
            stored = serializeTargetSnapshot(page.targets, page.nextPostCursor, prioritizeRootReplies);
          }
          index = 0;
          cursor = undefined;
          phase = "comments";
        }
      }
      const hasTargets = index < stored.targets.length;
      const canReadLikes = isX && hasInboxScopes(account.scope, ["like.read"]);
      const syncLikes =
        canReadLikes &&
        (hasTargets ||
          Boolean(
            await prisma.socialActivityItem.findFirst({
              where: { accountId, userId, canLike: true },
              select: { id: true },
            }),
          ));
      if (options.background) await requireSocialInbox(userId);
      const fresh =
        hasTargets || syncLikes
          ? await refreshedAccount(userId, accountId, workspaceId, options.background ? "background" : "manual")
          : undefined;
      // Keep one account from monopolizing the sweep, and cap billed reads on X.
      const accountReadLimit = options.background
        ? isX
          ? 1
          : MAX_BACKGROUND_READS_PER_ACCOUNT
        : options.automatic
          ? MIN_READS_PER_ACCOUNT
          : isX
            ? Math.min(MAX_MANUAL_X_READS, manualReadLimit)
            : manualReadLimit;
      // Browser and worker resume the same recent cursor with the same page size.
      const pageSize = options.automatic && isX ? X_RECENT_PAGE_SIZE : 50;
      while (
        fresh &&
        index < stored.targets.length &&
        remaining > Number(syncLikes) &&
        attempted < accountReadLimit &&
        Date.now() < deadline
      ) {
        await requireSocialInbox(userId);
        remaining -= 1;
        attempted += 1;
        const target = { ...stored.targets[index], accountId };
        if (target.readPhase) phase = target.readPhase;
        else if (phase === "comments" && !capabilities.has("comments")) phase = "quotes";
        const list = phase === "quotes" ? listSocialPostQuotes : listSocialPostComments;
        const itemPhase = phase;
        const response = await list(socialAccount(fresh), target, { cursor, limit: pageSize });
        const skippable =
          !response.ok &&
          ["not_found", "unsupported", "invalid_request", "permission_required"].includes(response.error.code);
        failure = !response.ok && !skippable ? response.error.message : undefined;
        const next = response.ok ? safeProviderCursor(response.data.nextCursor) : undefined;
        if (next && next !== cursor) cursor = next;
        else if (response.ok || skippable) {
          cursor = undefined;
          if (!target.readPhase && phase === "comments" && capabilities.has("quotes")) phase = "quotes";
          else {
            index += 1;
            phase = "comments";
          }
        }
        if (response.ok) processed += 1;
        const saved = await prisma.$transaction(
          async (tx) => {
            const saved = await tx.socialActivitySync.updateMany({
              where: { accountId, leaseToken: token },
              data: {
                ...syncProgress(),
                lastSyncedAt: response.ok ? new Date() : undefined,
                lastError: failure ?? null,
                lastErrorCode: response.ok || skippable ? null : response.error.code,
                coverage: response.ok ? (response.data.coverage ?? undefined) : undefined,
                retryAt: response.ok ? null : retryAt(response.error),
              },
            });
            if (saved.count && response.ok) await saveItems(tx, userId, fresh, target, itemPhase, response.data.data);
            return saved.count > 0;
          },
          { timeout: 15_000 },
        );
        if (!saved || (!response.ok && !skippable)) break;
      }
      if (
        fresh &&
        remaining > 0 &&
        Date.now() < deadline &&
        syncLikes &&
        (!options.background || !failure) &&
        hasInboxScopes(fresh.scope, ["like.read"])
      ) {
        // A manual refresh focused on X can look further back without taking
        // requests away from other platforms during routine polling.
        const pages = !options.automatic && options.focusedPlatform ? Math.min(2, remaining) : 1;
        remaining -= pages;
        const synced = await syncXLikes(
          fresh,
          token,
          pages,
          AbortSignal.timeout(Math.max(1, Math.min(5000, deadline - Date.now()))),
          options.background ? X_RECENT_PAGE_SIZE : undefined,
        ).catch(() => false);
        if (!synced && !failure) {
          failure = "X could not sync likes. Replies and quotes are still available.";
          await prisma.socialActivitySync.updateMany({
            where: { accountId, leaseToken: token },
            data: { lastError: failure, lastErrorCode: "likes_unavailable" },
          });
        } else if (synced && !failure) {
          await prisma.socialActivitySync.updateMany({
            where: { accountId, leaseToken: token, lastErrorCode: "likes_unavailable" },
            data: { lastError: null, lastErrorCode: null },
          });
        }
      }
      if (!hasTargets && (options.automatic || options.reset || !hasSnapshot)) {
        await prisma.socialActivitySync.updateMany({
          where: { accountId, leaseToken: token },
          data: {
            ...syncProgress(),
            lastError: failure ?? null,
            lastErrorCode: failure ? "likes_unavailable" : "no_tracked_posts",
          },
        });
      }
    } catch (error) {
      const needsReconnect = error instanceof InboxReconnectRequiredError;
      failure = needsReconnect
        ? error.message
        : "Could not finish refreshing this account. Previously synced items are still available.";
      await prisma.socialActivitySync.updateMany({
        where: { accountId, leaseToken: token },
        data: { lastError: failure, lastErrorCode: needsReconnect ? "authentication" : undefined },
      });
    } finally {
      await prisma.socialActivitySync.updateMany({
        where: { accountId, leaseToken: token },
        data: { leaseToken: null, leaseUntil: null },
      });
    }
    statuses.push({
      accountId,
      platform: account.platform,
      processed,
      error: failure,
      hasMore: Boolean(failure || cursor || index < stored.targets.length || stored.nextPostCursor),
    });
  }
  return {
    accounts: statuses,
    hasMore: statuses.length < accounts.length || statuses.some((account) => account.hasMore),
  };
}

async function ownedItem(
  userId: string,
  itemId: string,
  workspaceId: string | null,
  hideLinkedInMentions = false,
  actorId = userId,
) {
  const platforms = await scopedFeaturePlatforms("SOCIAL_INBOX", actorId, userId);
  const item = await prisma.socialActivityItem.findFirst({
    where: {
      id: itemId,
      userId,
      platform: { in: platforms },
      ...(hideLinkedInMentions ? { NOT: { platform: "linkedin", kind: "mention" } } : {}),
      isOwnActivity: false,
      account: { userId, workspaceId },
      OR: [{ postId: null }, { post: { userId } }],
      AND: [visibleKinds(await engagementPlatforms(userId, actorId))],
    },
  });
  if (!item) throw new NotFoundError("Social inbox item not found");
  return item;
}

function providerTarget(item: Awaited<ReturnType<typeof ownedItem>>): SocialComment {
  return {
    nativeId: item.nativeId,
    nativePostId: item.nativePostId,
    body: item.body,
    canReply: item.canReply,
    canLike: item.canLike,
    replyTarget: object(item.providerData),
  };
}

export function definitelyFailed(error: SocialActivityError): boolean {
  return [
    "permission_required",
    "app_permission_required",
    "authentication",
    "not_found",
    "unsupported",
    "rate_limited",
    "invalid_request",
  ].includes(error.code);
}

function replyStatus(reply: { status: string; updatedAt: Date }) {
  return reply.status === "pending" && Date.now() - reply.updatedAt.getTime() > ACTION_TIMEOUT_MS
    ? "uncertain"
    : reply.status;
}

function replyReceipt(reply: {
  id: string;
  status: string;
  updatedAt: Date;
  nativeReplyUrl: string | null;
  errorMessage: string | null;
  errorCode: string | null;
}) {
  return {
    replyId: reply.id,
    status: replyStatus(reply),
    nativeReplyUrl: safeNativeUrl(reply.nativeReplyUrl ?? undefined),
    errorMessage: reply.errorMessage ?? undefined,
    errorCode: reply.errorCode ?? undefined,
  };
}

// A cached empty history is insufficient: a user may have just replied in
// Threads. Require a complete, bounded read before claiming a delivery.
async function checkThreadsReply(account: ConnectedAccount, item: Awaited<ReturnType<typeof ownedItem>>) {
  if (!item.postId) return;
  const target = {
    key: item.nativePostId,
    accountId: item.accountId,
    postId: item.postId,
    nativePostId: item.nativePostId,
  };
  const unavailable = new ConflictError("Could not verify the full Threads conversation. No reply was sent.");
  let cursor: string | undefined;
  let found = false;
  const deadline = Date.now() + SYNC_BUDGET_MS;
  for (let page = 0; page < MAX_REQUESTS && Date.now() < deadline; page++) {
    const result = await listSocialPostComments(socialAccount(account), target, { cursor, limit: 50 }).catch(
      () => null,
    );
    if (!result?.ok) throw unavailable;
    for (const row of result.data.data) {
      if (row.nativeId === item.nativePostId) continue;
      if (row.isOwnedByMe === undefined) throw unavailable;
      if (row.nativeId === item.nativeId) {
        if (row.isOwnedByMe) throw unavailable;
        found = true;
      }
      if (!row.isOwnedByMe) continue;
      if (!isUsableNativeId(row.parentNativeId)) throw unavailable;
      if (row.parentNativeId !== item.nativeId) continue;
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM social_activity_sync WHERE "accountId" = ${account.id} FOR UPDATE`;
        await saveItems(tx, item.userId, account, target, "comments", [row]);
      });
      throw new ConflictError("This inbox item already has a reply.");
    }
    if (!result.data.nextCursor) {
      if (!found) throw unavailable;
      return;
    }
    cursor = safeProviderCursor(result.data.nextCursor);
    if (!cursor) throw unavailable;
  }
  throw unavailable;
}

/** Re-read the top-level comment on the selected media before consuming a single-use rule. */
export async function matchInstagramComment(ownerId: string, mediaId: string, commentId: string, text: string) {
  const rules = await prisma.instagramReplyRule.findMany({
    where: { mediaId, keyword: text, expiresAt: { gt: new Date() } },
    include: { account: true, post: { select: { accountResults: true, userId: true } } },
  });
  for (const rule of rules) {
    const { account, post } = rule;
    if (
      account.platform !== "instagram" ||
      post.userId !== account.userId ||
      !account.scope?.split(/[,\s]+/u).includes("instagram_business_manage_comments")
    )
      continue;
    const receipt = object(object(post.accountResults)[account.id]);
    if (receipt.success !== true || receipt.postId !== mediaId) continue;
    const connected = decryptConnectedAccountSecrets(account);
    const owners = new Set([account.platformAccountId, ...getVerifiedInstagramProfileIds(connected.tokenMetadata)]);
    if (
      usesInstagramFacebookLogin(connected.tokenMetadata) ||
      !owners.has(ownerId) ||
      !(await hasEngagement("instagram", account.userId)) ||
      !(await hasPlatformFeature(account.userId, "SOCIAL_INBOX", "instagram"))
    )
      continue;
    const target = {
      key: account.id + ":" + mediaId,
      accountId: account.id,
      postId: rule.postId,
      nativePostId: mediaId,
      nativeUrl: safeNativeUrl(typeof receipt.postUrl === "string" ? receipt.postUrl : undefined),
    };
    const result = await listSocialPostComments(socialAccount(connected), target, { limit: 50 });
    if (!result.ok) continue;
    const row = result.data.data.find((c) => c.nativeId === commentId);
    if (
      !row ||
      row.nativePostId !== mediaId ||
      row.body.trim() !== rule.keyword ||
      row.parentNativeId ||
      !row.canReply ||
      !row.createdAt ||
      !(Date.parse(row.createdAt) >= rule.createdAt.getTime()) ||
      !row.author?.id ||
      owners.has(row.author.id) ||
      isSelf(connected, target, row) ||
      result.data.data.some((c) => c.parentNativeId === commentId && isSelf(connected, target, c))
    )
      continue;
    const item = await prisma.$transaction(async (tx) => {
      await saveItems(tx, account.userId, connected, target, "comments", [row]);
      const current = await tx.socialActivityItem.findFirst({
        where: {
          userId: account.userId,
          accountId: account.id,
          nativeId: commentId,
          postId: rule.postId,
          moderation: null,
          kind: "comment",
          canReply: true,
          isOwnActivity: false,
          replies: { none: {} },
        },
        select: { id: true },
      });
      if (!current) return;
      const claim = await tx.instagramReplyRule.deleteMany({ where: { id: rule.id, expiresAt: { gt: new Date() } } });
      if (claim.count) return current;
    });
    // Claim once before contacting Meta. Never retry a write with unknown delivery.
    if (item)
      await sendSocialReply(account.userId, {
        itemId: item.id,
        body: rule.body,
        workspaceId: account.workspaceId,
        idempotencyKey: "ig_rule_" + rule.id,
      });
  }
}

export async function sendSocialReply(
  userId: string,
  input: {
    itemId: string;
    body: string;
    idempotencyKey: string;
    workspaceId?: string | null;
    excludeYouTube?: boolean;
    hideLinkedInMentions?: boolean;
    actorId?: string;
  },
) {
  await requireSocialInbox(userId);
  const body = input.body.trim();
  if (!body || body.length > 5000) throw new BadRequestError("Replies must be between 1 and 5,000 characters.");
  if (!/^[a-zA-Z0-9_-]{12,160}$/u.test(input.idempotencyKey)) throw new BadRequestError("Invalid reply key");
  const workspaceId = input.workspaceId ?? null;
  const item = await ownedItem(userId, input.itemId, workspaceId, input.hideLinkedInMentions, input.actorId);
  if (input.excludeYouTube && item.platform === "youtube") youtubeUnsupported();
  const key = { userId_idempotencyKey: { userId, idempotencyKey: input.idempotencyKey } };
  let reply = await prisma.socialActivityReply.findUnique({ where: key });
  if (reply && (reply.activityItemId !== item.id || reply.body !== body))
    throw new ConflictError("This reply key belongs to a different reply.");
  if (reply && reply.status !== "failed") return replyReceipt(reply);
  const sent = await prisma.socialActivityReply.findFirst({
    where: { activityItemId: item.id, status: "sent" },
  });
  if (sent) {
    // A concurrent retry can finish delivery between the key lookup and this read.
    if (sent.userId === userId && sent.idempotencyKey === input.idempotencyKey) {
      if (sent.body !== body) throw new ConflictError("This reply key belongs to a different reply.");
      return replyReceipt(sent);
    }
    throw new ConflictError("This inbox item already has a reply.");
  }
  if (item.moderation === "deleted") throw new NotFoundError("Social inbox item not found");
  if (item.kind === "story_reply") checkStoryReply(item.eventAt, body);
  if (!item.canReply) throw new BadRequestError("Replies are unavailable for this item.");
  const account = await refreshedAccount(userId, item.accountId, workspaceId);
  if (
    item.platform === "linkedin" &&
    item.kind === "mention" &&
    !hasInboxScopes(account.scope, ["w_organization_social_feed"])
  )
    throw new BadRequestError("Reconnect this Page with LinkedIn comment permissions.");
  await requireSocialInbox(userId);
  if (item.kind === "story_reply") {
    const target = object(item.providerData);
    // Sender IDs are scoped to the Meta app that received the Story response.
    if (typeof target.viaPage === "boolean" && target.viaPage !== usesInstagramFacebookLogin(account.tokenMetadata))
      throw new BadRequestError("Reconnect Instagram to reply privately.");
    validateStoryTarget(account, target.recipient);
  }
  if (item.platform === "threads") {
    await checkThreadsReply(account, item);
    // A competing delivery can finish during a paginated read. The pending
    // uniqueness constraint only covers deliveries still in flight.
    const concurrent = await prisma.socialActivityReply.findFirst({
      where: { activityItemId: item.id, status: "sent" },
    });
    if (concurrent) {
      if (concurrent.idempotencyKey === input.idempotencyKey && concurrent.body === body)
        return replyReceipt(concurrent);
      throw new ConflictError("This inbox item already has a reply.");
    }
  }
  try {
    if (reply) {
      const claim = await prisma.socialActivityReply.updateMany({
        where: { id: reply.id, status: "failed" },
        data: { status: "pending", errorCode: null, errorMessage: null },
      });
      if (!claim.count) return replyReceipt(await prisma.socialActivityReply.findUniqueOrThrow({ where: key }));
    } else {
      reply = await prisma.socialActivityReply.create({
        data: {
          accountId: item.accountId,
          activityItemId: item.id,
          userId,
          body,
          idempotencyKey: input.idempotencyKey,
        },
      });
    }
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    const previous = await prisma.socialActivityReply.findUnique({ where: key });
    if (previous?.activityItemId === item.id && previous.body === body) return replyReceipt(previous);
    throw new ConflictError("A reply is already pending for this item, or this key belongs to a different reply.");
  }

  if (
    item.kind === "story_reply" &&
    !(await prisma.socialActivityItem.findFirst({
      where: { id: item.id, userId, accountId: item.accountId, moderation: null, canReply: true },
      select: { id: true },
    }))
  ) {
    await prisma.socialActivityReply.deleteMany({ where: { id: reply.id, status: "pending" } });
    throw new NotFoundError("Social inbox item not found");
  }
  const response = await (
    item.kind === "story_reply"
      ? sendStoryReply(account, object(item.providerData).recipient, body)
      : replyToSocialComment({
          account: socialAccount(account),
          target: providerTarget(item),
          text: body,
        })
  ).catch(() => ({
    ok: false as const,
    error: { code: "uncertain" as const, message: "Check the platform to confirm delivery." },
  }));
  const replyUpdate = {
    where: { id: reply.id },
    data: response.ok
      ? {
          status: "sent",
          nativeReplyId: response.data.nativeId,
          nativeReplyUrl: safeNativeUrl(response.data.nativeUrl),
        }
      : {
          status: definitelyFailed(response.error) ? "failed" : "uncertain",
          errorCode: response.error.code,
          errorMessage: response.error.message,
        },
  };
  if (!response.ok || !isMetaCommentPlatform(mapPlatformName(account.platform))) {
    return replyReceipt(await prisma.socialActivityReply.update(replyUpdate));
  }

  const result = await prisma.$transaction(
    async (tx) => {
      // The sync transaction locks this row before it reads receipts and saves a page.
      await tx.$queryRaw`SELECT id FROM social_activity_sync WHERE "accountId" = ${account.id} FOR UPDATE`;
      const updated = await tx.socialActivityReply.update(replyUpdate);
      await tx.socialActivityItem.updateMany({
        where: { userId, accountId: account.id, nativeId: response.data.nativeId, isOwnActivity: false },
        data: { isOwnActivity: true },
      });
      return updated;
    },
    { timeout: 15_000 },
  );
  return replyReceipt(result);
}

export async function sendSocialLike(
  userId: string,
  itemId: string,
  workspaceId: string | null = null,
  excludeYouTube = false,
  hideLinkedInMentions = false,
  actorId = userId,
) {
  await requireSocialInbox(userId);
  const item = await ownedItem(userId, itemId, workspaceId, hideLinkedInMentions, actorId);
  if (excludeYouTube && item.platform === "youtube") youtubeUnsupported();
  if (item.liked) return { liked: true, status: "sent" };
  if (!item.canLike) throw new BadRequestError("Likes are unavailable for this item.");
  const account = await refreshedAccount(userId, item.accountId, workspaceId);
  await requireSocialInbox(userId);
  if (item.platform === "x" && !hasInboxScopes(account.scope, ["like.write"])) {
    throw new BadRequestError("Reconnect X with permission to like inbox items.");
  }
  const attemptAt = new Date();
  const claim = await prisma.socialActivityItem.updateMany({
    where: {
      id: itemId,
      userId,
      liked: false,
      OR: [
        { likeStatus: null },
        { likeStatus: { not: "pending" } },
        { likeAttemptAt: { lt: new Date(attemptAt.getTime() - ACTION_TIMEOUT_MS) } },
      ],
    },
    data: { likeStatus: "pending", likeAttemptAt: attemptAt, likeError: null },
  });
  if (!claim.count) {
    const latest = await ownedItem(userId, itemId, workspaceId);
    return { liked: latest.liked, status: latest.liked ? "sent" : "pending" };
  }
  const response = await likeSocialItem({ account: socialAccount(account), target: providerTarget(item) }).catch(
    () => ({
      ok: false as const,
      error: { code: "uncertain" as const, message: "Check the platform to confirm the like." },
    }),
  );
  const status = response.ok ? "sent" : definitelyFailed(response.error) ? "failed" : "uncertain";
  const errorMessage = response.ok ? undefined : response.error.message;
  await prisma.socialActivityItem.updateMany({
    where: { id: itemId, userId, liked: false, likeAttemptAt: attemptAt },
    data: { liked: response.ok, likeStatus: status, likeError: errorMessage },
  });
  return { liked: response.ok, status, errorMessage, errorCode: response.ok ? undefined : response.error.code };
}

// Add feed without dropping fields already used by other Page integrations.
async function subscribePageFeed(token: string) {
  const url = "https://graph.facebook.com/v25.0/me/subscribed_apps";
  const headers = { Authorization: "Bearer " + token };
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error("Cannot read Page subscriptions");
  const body = (await res.json()) as { data: { id: string; subscribed_fields?: string[] }[] };
  const fields = new Set(body.data.find((a) => a.id === appSettings.FACEBOOK_CLIENT_ID)?.subscribed_fields);
  if (fields.has("feed")) return;
  fields.add("feed");
  const saved = await fetch(url, {
    method: "POST",
    headers,
    body: new URLSearchParams({ subscribed_fields: [...fields].join(",") }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await saved.json();
  if (!saved.ok || !result.success) throw new Error("Cannot subscribe to Page feed");
}
