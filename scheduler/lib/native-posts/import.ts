import { createHash, randomBytes, randomUUID } from "node:crypto";

import { listNativePosts, NativePostRequestRejectedError, type NativePost } from "@simple-post/sdk";
import { computeEngagements } from "@simple-post/sdk/analytics";

import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { hasEngagement, requireEngagement } from "@/lib/engagement";
import { linkedinNativeHistoryEnabled } from "@/lib/native-posts/linkedin";
import { getNativeScanPolicy } from "@/lib/native-posts/policy";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { reloadAccountSecrets, withAccountLock } from "@/lib/posting/account-lock";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets, decryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { ApiError, BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";

import type { Prisma } from "@prisma/client";

export const MONTH = 30 * 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
const LEASE_MS = 120_000;
const POLICY_RECHECK_MS = 6 * HOUR;
type ScanMode = "scheduled" | "manual";
const idle = { imported: 0, hasMore: false };
const GENERIC_ERROR = "Could not read post history. Check the connection and provider permissions.";

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

async function automaticInterval(userId: string, platform: string, tx?: Prisma.TransactionClient) {
  if (!(await hasEngagement(platform, userId)))
    throw new ForbiddenError("External imports are disabled for this platform.");
  const { automaticHours, linkedinEnabled } = await getNativeScanPolicy(userId, tx);
  if (!automaticHours) throw new ForbiddenError("Native post tracking requires Advanced or Pro.");
  if (platform === "linkedin" && !linkedinEnabled) throw new ForbiddenError("LinkedIn post tracking is disabled.");
  return automaticHours * HOUR;
}

/** Post history is part of ENGAGEMENT_ADVANCED for the owner and the person acting, on this account's platform. */
export async function requireTrackableAccount(
  ownerId: string,
  actorId: string,
  workspaceId: string | null,
  accountId: string,
) {
  const platforms = await requireEngagement(ownerId, actorId);
  const account = await prisma.connectedAccount.findFirst({
    where: { id: accountId, userId: ownerId, workspaceId, platform: { in: platforms } },
    select: { id: true },
  });
  if (!account) throw new NotFoundError("Connected account not found");
}

export async function configureNativeTracking(
  userId: string,
  workspaceId: string | null,
  accountId: string,
  enable: boolean,
) {
  const account = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId, workspaceId } });
  if (!account) throw new NotFoundError("Connected account not found");
  if (!enable) {
    await prisma.nativePostImport.deleteMany({ where: { accountId, account: { userId, workspaceId } } });
    return { enabled: false };
  }
  await automaticInterval(userId, account.platform);
  if (isPreviewOnlyTokenMetadata(decryptTokenMetadata(account.tokenMetadata)))
    throw new BadRequestError("Reconnect this preview account before tracking posts.");
  const telegram = account.platform === "telegram";
  if (telegram && !account.platformAccountId.startsWith("-100"))
    throw new BadRequestError("Telegram post tracking requires a channel connection.");
  const scopes = new Set(account.scope?.split(/[\s,]+/u));
  const required: Record<string, string[][]> = {
    x: [["tweet.read"], ["users.read"]],
    twitter: [["tweet.read"], ["users.read"]],
    linkedin: [
      [account.platformAccountId.startsWith("urn:li:organization:") ? "r_organization_social" : "r_member_social"],
    ],
    tiktok: [["video.list"]],
    facebook: [["pages_read_engagement"]],
    instagram: [["instagram_basic", "instagram_business_basic"]],
    threads: [["threads_basic"]],
    youtube: [
      [
        "https://www.googleapis.com/auth/youtube.readonly",
        "https://www.googleapis.com/auth/youtube",
        "https://www.googleapis.com/auth/youtube.force-ssl",
      ],
    ],
    pinterest: [["pins:read"], ["boards:read"]],
  };
  // Older providers sometimes omitted the grant. For new paid/restricted capabilities require explicit proof.
  if (account.scope || ["x", "twitter", "linkedin", "tiktok"].includes(account.platform)) {
    const missing = (required[account.platform] ?? []).find(
      (alternatives) => !alternatives.some((scope) => scopes.has(scope)),
    );
    if (missing) throw new BadRequestError(`Reconnect this account after granting ${missing.join(" or ")}.`);
  }
  const secret = telegram ? randomBytes(32).toString("base64url") : undefined;
  const now = new Date();
  const data = {
    accountId,
    enabledAt: now,
    nextCheckAt: telegram ? null : now,
    secretHash: secret ? digest(secret) : null,
  };
  const created = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    if (!(await tx.connectedAccount.findFirst({ where: { id: accountId, userId, workspaceId }, select: { id: true } })))
      throw new NotFoundError("Connected account not found");
    return tx.nativePostImport.createMany({ data, skipDuplicates: true });
  });
  return {
    enabled: true,
    ...(created.count && secret
      ? { secret, webhookPath: `/api/webhooks/telegram/channel-posts/${encodeURIComponent(accountId)}` }
      : {}),
  };
}

class NativeBudgetInFlight extends Error {}

class ScanCooldown extends ApiError {
  constructor(public readonly retryAt: Date) {
    super(`Another scan is available at ${retryAt.toISOString()}.`, 429, "RATE_LIMITED");
  }
}

async function reserveXReads(tx: Prisma.TransactionClient, userId: string) {
  await tx.$executeRaw`DELETE FROM "native_read_reservation" WHERE "userId"=${userId} AND "createdAt"<(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')-interval '30 days'`;
  const spent = await tx.nativeReadReservation.aggregate({ where: { userId }, _sum: { quantity: true } });
  const quantity = 100 - (spent._sum.quantity ?? 0);
  if (quantity < 5) {
    const [inFlight] = await tx.$queryRaw<
      { pending: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM "native_read_reservation" WHERE "userId"=${userId} AND "createdAt">CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS pending`;
    if (inFlight.pending) throw new NativeBudgetInFlight();
    throw new ApiError("The rolling 30-day X history budget is exhausted.", 429, "RATE_LIMITED");
  }
  // The short grace period protects a reservation even if the worker exits during the bounded HTTP call.
  const id = randomUUID();
  await tx.$executeRaw`INSERT INTO "native_read_reservation" ("id","userId","quantity","createdAt") VALUES (${id},${userId},${quantity},(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')+interval '2 minutes')`;
  return { id, quantity };
}

type ScanClock = { userId: string; key: string; interval: number };
async function checkScanClock(client: Pick<Prisma.TransactionClient, "nativeScanClock">, clock: ScanClock) {
  const { userId, key, interval } = clock;
  const previous = await client.nativeScanClock.findUnique({ where: { userId_key: { userId, key } } });
  if (previous) {
    const retryAt = new Date(previous.attemptedAt.getTime() + interval);
    if (retryAt.getTime() > Date.now()) throw new ScanCooldown(retryAt);
  }
}

async function admitPage(
  account: { id: string; userId: string; workspaceId: string | null; platform: string; platformAccountId: string },
  lease: string,
  clock: ScanClock | null,
) {
  const { id: accountId, userId, workspaceId, platform, platformAccountId } = account;
  const isX = platform === "x" || platform === "twitter";
  const admission = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const now = new Date();
    const owned = await tx.nativePostImport.updateMany({
      where: { accountId, lease, account: { userId, workspaceId } },
      data: { leaseUntil: new Date(now.getTime() + LEASE_MS) },
    });
    if (!owned.count) throw new ConflictError("Tracking changed during import.");
    const interval = await automaticInterval(userId, platform, tx);
    if (clock) {
      await checkScanClock(tx, { ...clock, interval: clock.key === "manual" ? 24 * HOUR : interval });
      if (clock.key !== "manual") {
        // The same identity can be connected in multiple workspaces. Rotate the shared slot without sharing posts or tokens.
        const first = await tx.nativePostImport.findFirst({
          where: {
            account: { userId, platformAccountId, platform: isX ? { in: ["x", "twitter"] } : platform },
            OR: [{ lastError: null }, { nextCheckAt: { lte: now } }],
          },
          orderBy: [
            { lastAutomaticAttemptAt: { sort: "asc", nulls: "first" } },
            { enabledAt: "asc" },
            { accountId: "asc" },
          ],
          select: { accountId: true },
        });
        if (first && first.accountId !== accountId) {
          await tx.nativePostImport.updateMany({
            where: { accountId: first.accountId, nextCheckAt: { gt: now } },
            data: { nextCheckAt: now },
          });
          return null;
        }
        await tx.nativePostImport.update({ where: { accountId }, data: { lastAutomaticAttemptAt: now } });
      }
      const { key } = clock;
      await tx.nativeScanClock.upsert({
        where: { userId_key: { userId, key } },
        create: { userId, key, attemptedAt: now },
        update: { attemptedAt: now },
      });
    }
    return { admittedAt: now, reservation: isX ? await reserveXReads(tx, userId) : null };
  });
  if (!admission) throw new ScanCooldown(new Date(Date.now() + LEASE_MS));
  return admission;
}

// Read existing publish results once per page (including thread segments and additional placements).
export async function saveNativePosts(
  tx: Prisma.TransactionClient,
  userId: string,
  accountId: string,
  platform: string,
  posts: NativePost[],
) {
  if (posts.length === 0) return 0;
  const ids = [
    ...new Set(posts.flatMap((post) => [post.id, ...(post.platformData?.videoId ? [post.platformData.videoId] : [])])),
  ];
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"native-post:" + accountId},0))`;
  const known = await tx.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT native.id FROM "_ConnectedAccountToPost" AS connection
    JOIN "post" AS p ON p.id=connection."B"
    CROSS JOIN LATERAL native_delivery_ids(p."accountResults" -> ${accountId},p."threadResults" -> ${accountId},p."firstCommentResults" -> ${accountId}) AS native(id)
    WHERE connection."A"=${accountId} AND p."userId"=${userId} AND p."importedNativeAccountId" IS NULL AND native.id=ANY(${ids}::text[])
    UNION SELECT a."platformPostId" FROM "post_analytics" a JOIN "post" p ON p.id=a."postId"
      WHERE a."accountId"=${accountId} AND a."userId"=${userId} AND p."importedNativeAccountId" IS NULL AND a."platformPostId"=ANY(${ids}::text[])`;
  const existing = new Set(known.map((row) => row.id));
  const rows: Prisma.PostCreateManyInput[] = [];
  for (const post of posts) {
    if (existing.has(post.id) || (post.platformData?.videoId && existing.has(post.platformData.videoId))) continue;
    existing.add(post.id);
    rows.push({
      importedNativeId: post.id,
      importedNativeAccountId: accountId,
      userId,
      message: post.body,
      status: "published",
      createdAt: new Date(post.publishedAt),
      updatedAt: new Date(post.editedAt ?? post.publishedAt),
      publishedAt: new Date(post.publishedAt),
      accountResults: {
        [accountId]: {
          accountId,
          platform,
          success: true,
          postId: post.id,
          completedAt: post.publishedAt,
          ...(post.url && { postUrl: post.url }),
          ...(post.platformData && { platformData: post.platformData }),
        },
      },
    });
  }
  if (rows.length === 0) return 0;
  const inserted = await tx.post.createManyAndReturn({
    skipDuplicates: true,
    data: rows,
    select: { id: true, importedNativeId: true },
  });
  if (inserted.length > 0)
    await tx.$executeRaw`INSERT INTO "_ConnectedAccountToPost" ("A","B") SELECT ${accountId}, unnest(${inserted.map((row) => row.id)}::text[]) ON CONFLICT DO NOTHING`;
  if (platform === "x" || platform === "twitter") {
    const nativeByKey = new Map(posts.map((post) => [post.id, post]));
    const snapshots = inserted.flatMap((row) => {
      const post = nativeByKey.get(row.importedNativeId!);
      return post
        ? [
            {
              postId: row.id,
              accountId,
              userId,
              platform: "x",
              sourcePostId: post.id,
              platformPostId: post.id,
              publishedAt: new Date(post.publishedAt),
              ...post.metrics,
              engagements: post.metrics ? computeEngagements(post.metrics) : null,
              nextRefreshAt: new Date("9999-01-01T00:00:00Z"),
              status: post.metrics ? "ok" : "unsupported",
              fetchedAt: new Date(),
              message: "Metrics captured during the bounded X timeline import.",
            },
          ]
        : [];
    });
    if (snapshots.length > 0) await tx.postAnalytics.createMany({ data: snapshots, skipDuplicates: true });
  }
  return inserted.length;
}

export async function importNativePosts(
  userId: string,
  workspaceId: string | null,
  accountId: string,
  mode: ScanMode = "scheduled",
) {
  const now = new Date(),
    lease = randomUUID();
  const manual = mode === "manual";
  const claimed = await prisma.nativePostImport.updateMany({
    where: {
      accountId,
      account: { userId, workspaceId },
      ...(manual ? {} : { nextCheckAt: { lte: now } }),
      OR: [{ lease: null }, { leaseUntil: { lt: now } }],
    },
    data: { lease, leaseUntil: new Date(now.getTime() + LEASE_MS) },
  });
  if (!claimed.count) {
    if (!manual) return idle;
    const account = await prisma.connectedAccount.findFirst({
      where: { id: accountId, userId, workspaceId },
      select: { nativePostImport: { select: { accountId: true } } },
    });
    if (!account) throw new NotFoundError("Connected account not found");
    throw new ConflictError(
      account.nativePostImport ? "A history scan is already running." : "Enable post tracking first.",
    );
  }
  let interval = 24 * HOUR;
  let nextSweepAt: Date | null = null;
  try {
    const state = await prisma.nativePostImport.findFirst({
      where: { accountId, lease, account: { userId, workspaceId } },
      include: { account: true },
    });
    if (!state) throw new ConflictError("Tracking changed during import.");
    interval = await automaticInterval(userId, state.account.platform);
    if (state.account.platform === "telegram") throw new BadRequestError("Telegram receives channel posts by webhook.");
    if (isPreviewOnlyTokenMetadata(decryptTokenMetadata(state.account.tokenMetadata)))
      throw new BadRequestError("Reconnect this preview account before tracking posts.");
    const cursorExpiresAt = state.cursor && state.startedAt ? state.startedAt.getTime() + MONTH : 0;
    const isX = ["x", "twitter"].includes(state.account.platform);
    if (manual && cursorExpiresAt > Date.now())
      throw new ConflictError("The current history scan is still fetching pages.");
    const clock = {
      userId,
      key: manual ? "manual" : `scheduled:${isX ? "x" : state.account.platform}:${state.account.platformAccountId}`,
      interval: manual ? 24 * HOUR : interval,
    };
    // Six-hour checks on Advanced usually only read the clock. Non-X pages finish the sweep already admitted.
    if (isX || cursorExpiresAt <= Date.now()) await checkScanClock(prisma, clock);
    const account = await withAccountLock(accountId, async () => {
      const latest = await reloadAccountSecrets(decryptConnectedAccountSecrets(state.account));
      const refreshed = await refreshConnectedAccountIfNeeded(latest, { reason: "background" });
      if (refreshed.error) throw new BadRequestError(GENERIC_ERROR);
      return refreshed.account;
    });
    // Refresh can wait behind a lengthy publish. Reserve paid reads and recheck the lease only when ready to send.
    const continuing = cursorExpiresAt > Date.now();
    const { admittedAt, reservation } = await admitPage(state.account, lease, isX || !continuing ? clock : null);
    const cutoff = new Date(admittedAt.getTime() - MONTH);
    nextSweepAt = manual
      ? state.nextCheckAt
      : (!isX && continuing && state.resumeScheduleAt) || new Date(admittedAt.getTime() + POLICY_RECHECK_MS);
    // X timelines can lag behind wall-clock time. Advance to the requested upper bound.
    const startedAt = continuing ? state.startedAt! : new Date(admittedAt.getTime() - (isX ? 30_000 : 0));
    const previousSince =
      continuing && state.since ? state.since.getTime() : (state.completedAt?.getTime() ?? 0) - (isX ? 0 : 10 * 60_000);
    // X may return a cursor several hours before its next permitted request. Keep every page inside the moving window.
    const since = new Date(Math.max(cutoff.getTime(), previousSince));
    let page;
    try {
      const meta = account.tokenMetadata;
      page = await listNativePosts(
        {
          platform: account.platform,
          accountId,
          platformAccountId: account.platformAccountId,
          accessToken: account.accessToken,
          credentials: usesInstagramFacebookLogin(meta)
            ? { graphApi: "facebook" }
            : meta && typeof meta === "object" && !Array.isArray(meta)
              ? meta
              : {},
        },
        since,
        reservation?.quantity ?? 50,
        continuing ? state.cursor! : undefined,
        startedAt,
      );
    } catch (error) {
      if (reservation && error instanceof NativePostRequestRejectedError)
        await prisma.nativeReadReservation.deleteMany({ where: { id: reservation.id } });
      // A timeout may already have incurred a read charge. Retain the reservation.
      throw new BadRequestError(GENERIC_ERROR);
    }
    if (reservation)
      await prisma.$executeRaw`UPDATE "native_read_reservation" SET "quantity"=${Math.min(reservation.quantity, page.fetched)},"createdAt"=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') WHERE "id"=${reservation.id}`;
    if (page.cursor && page.cursor === state.cursor) throw new BadRequestError(GENERIC_ERROR);
    const cursor = reservation && page.fetched >= reservation.quantity ? null : (page.cursor ?? null);
    const resumePages = Boolean(cursor && !isX);
    return await prisma.$transaction(
      async (tx) => {
        await lockUserForQuota(tx, userId);
        const owned = await tx.nativePostImport.updateMany({
          where: { accountId, lease, account: { userId, workspaceId } },
          data: {
            cursor,
            since,
            startedAt,
            ...(!cursor && { completedAt: startedAt }),
            lastError: null,
            lease: null,
            leaseUntil: null,
            resumeScheduleAt: resumePages ? nextSweepAt : null,
            nextCheckAt: resumePages ? now : nextSweepAt,
          },
        });
        if (!owned.count) throw new ConflictError("Tracking changed during import.");
        return {
          imported: await saveNativePosts(
            tx,
            userId,
            accountId,
            state.account.platform,
            page.posts.filter((post) => Date.parse(post.publishedAt) >= cutoff.getTime()),
          ),
          hasMore: Boolean(cursor),
        };
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    const inFlight = error instanceof NativeBudgetInFlight;
    const deferred = error instanceof ScanCooldown || inFlight;
    const message = error instanceof ApiError ? error.message : GENERIC_ERROR;
    const retryAt =
      error instanceof ScanCooldown
        ? error.retryAt
        : inFlight
          ? new Date(Date.now() + LEASE_MS)
          : (nextSweepAt ?? new Date(Date.now() + interval));
    await prisma.nativePostImport.updateMany({
      where: { accountId, lease },
      data: {
        lease: null,
        leaseUntil: null,
        ...(!manual && { nextCheckAt: new Date(Math.min(retryAt.getTime(), Date.now() + POLICY_RECHECK_MS)) }),
        ...(!deferred &&
          (!manual || nextSweepAt !== null) &&
          !(error instanceof ConflictError) && {
            lastError: message,
            ...(!manual && { cursor: null, resumeScheduleAt: null }),
          }),
      },
    });
    if (manual && inFlight)
      throw new ConflictError("Another X connection is using the history read budget. Retry shortly.");
    if (!manual && (deferred || error instanceof ForbiddenError)) return { imported: 0, hasMore: inFlight };
    throw error;
  }
}

export async function runNativePostTracking() {
  const now = new Date();
  const due = await prisma.nativePostImport.findMany({
    take: 4,
    where: {
      nextCheckAt: { lte: now },
      account: { platform: { notIn: linkedinNativeHistoryEnabled() ? ["telegram"] : ["telegram", "linkedin"] } },
      OR: [{ lease: null }, { leaseUntil: { lt: now } }],
    },
    orderBy: [{ nextCheckAt: "asc" }, { accountId: "asc" }],
    select: { account: { select: { id: true, userId: true, workspaceId: true } } },
  });
  const outcomes = await Promise.allSettled(
    due.map(({ account }) => importNativePosts(account.userId, account.workspaceId, account.id)),
  );
  const failure = outcomes.find((outcome) => outcome.status === "rejected");
  if (failure) throw failure.reason;
}
