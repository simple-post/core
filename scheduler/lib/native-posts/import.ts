import { createHash, randomBytes, randomUUID } from "node:crypto";

import { listNativePosts, NativePostRequestRejectedError, type NativePost } from "@simple-post/sdk";

import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { canRefreshAnalytics } from "@/lib/post-analytics/access";
import { reloadAccountSecrets, withAccountLock } from "@/lib/posting/account-lock";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets, decryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";

import type { Prisma } from "@prisma/client";

export const MONTH = 30 * 24 * 60 * 60_000;
const SIX_HOURS = 6 * 60 * 60_000;
const GENERIC_ERROR = "Could not read post history. Check the connection and provider permissions.";

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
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
  if (!(await canRefreshAnalytics(userId))) throw new ForbiddenError("Post tracking requires an active plan or trial.");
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

async function reserveReads(userId: string, workspaceId: string | null, accountId: string, lease: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"native-x:" + userId}, 0))`;
    const owned = await tx.nativePostImport.updateMany({
      where: { accountId, lease, account: { userId, workspaceId } },
      data: { leaseUntil: new Date(Date.now() + 120_000) },
    });
    if (!owned.count) throw new ConflictError("Tracking changed during import.");
    await tx.$executeRaw`DELETE FROM "native_read_reservation" WHERE "userId"=${userId} AND "createdAt"<(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')-interval '30 days'`;
    const spent = await tx.nativeReadReservation.aggregate({ where: { userId }, _sum: { quantity: true } });
    const quantity = 100 - (spent._sum.quantity ?? 0);
    if (quantity < 5) {
      const [inFlight] = await tx.$queryRaw<
        { pending: boolean }[]
      >`SELECT EXISTS(SELECT 1 FROM "native_read_reservation" WHERE "userId"=${userId} AND "createdAt">CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS pending`;
      if (inFlight.pending) throw new NativeBudgetInFlight();
      throw new BadRequestError("The rolling 30-day X history budget is exhausted.");
    }
    // The short grace period protects a reservation even if the worker exits during the bounded HTTP call.
    const id = randomUUID();
    await tx.$executeRaw`INSERT INTO "native_read_reservation" ("id","userId","quantity","createdAt") VALUES (${id},${userId},${quantity},(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')+interval '2 minutes')`;
    return { id, quantity };
  });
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
  const ids = [...new Set(posts.map((post) => post.id))];
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"native-post:" + accountId},0))`;
  const known = await tx.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT native.id FROM "_ConnectedAccountToPost" AS connection
    JOIN "post" AS p ON p.id=connection."B"
    CROSS JOIN LATERAL native_delivery_ids(p."accountResults" -> ${accountId},p."threadResults" -> ${accountId}) AS native(id)
    WHERE connection."A"=${accountId} AND p."userId"=${userId} AND p."importedNativeAccountId" IS NULL AND native.id=ANY(${ids}::text[])
    UNION SELECT a."platformPostId" FROM "post_analytics" a JOIN "post" p ON p.id=a."postId"
      WHERE a."accountId"=${accountId} AND a."userId"=${userId} AND p."importedNativeAccountId" IS NULL AND a."platformPostId"=ANY(${ids}::text[])`;
  const existing = new Set(known.map((row) => row.id));
  const rows: Prisma.PostCreateManyInput[] = [];
  for (const post of posts) {
    if (existing.has(post.id)) continue;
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

export async function importNativePosts(userId: string, workspaceId: string | null, accountId: string) {
  const now = new Date(),
    cutoff = new Date(now.getTime() - MONTH),
    lease = randomUUID();
  const claimed = await prisma.nativePostImport.updateMany({
    where: {
      accountId,
      account: { userId, workspaceId },
      nextCheckAt: { lte: now },
      OR: [{ lease: null }, { leaseUntil: { lt: now } }],
    },
    data: { lease, leaseUntil: new Date(now.getTime() + 120_000) },
  });
  if (!claimed.count) return { imported: 0, hasMore: false };
  try {
    const state = await prisma.nativePostImport.findUniqueOrThrow({ where: { accountId }, include: { account: true } });
    if (!(await canRefreshAnalytics(userId)))
      throw new ForbiddenError("Post tracking requires an active plan or trial.");
    if (isPreviewOnlyTokenMetadata(decryptTokenMetadata(state.account.tokenMetadata)))
      throw new BadRequestError("Reconnect this preview account before tracking posts.");
    const continuing = Boolean(state.cursor && state.startedAt && state.startedAt > cutoff);
    const isX = ["x", "twitter"].includes(state.account.platform);
    // X timelines can lag behind wall-clock time. Advance to the requested upper bound.
    const startedAt = continuing ? state.startedAt! : new Date(now.getTime() - (isX ? 30_000 : 0));
    const since =
      continuing && state.since
        ? state.since
        : new Date(Math.max(cutoff.getTime(), (state.completedAt?.getTime() ?? 0) - (isX ? 0 : 10 * 60_000)));
    const account = await withAccountLock(accountId, async () => {
      const latest = await reloadAccountSecrets(decryptConnectedAccountSecrets(state.account));
      const refreshed = await refreshConnectedAccountIfNeeded(latest, { reason: "background" });
      if (refreshed.error) throw new BadRequestError(GENERIC_ERROR);
      return refreshed.account;
    });

    const reservation = isX ? await reserveReads(userId, workspaceId, accountId, lease) : null;
    const meta = account.tokenMetadata;
    let page;
    try {
      page = await listNativePosts(
        {
          platform: account.platform,
          accountId,
          platformAccountId: account.platformAccountId,
          accessToken: account.accessToken,
          credentials: meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {},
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
    // When the X cap is reached, the next cycle should start with the newest posts.
    if (page.cursor && page.cursor === state.cursor) throw new BadRequestError(GENERIC_ERROR);
    const cursor = isX && reservation && page.fetched >= reservation.quantity ? null : (page.cursor ?? null);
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
            nextCheckAt: new Date(now.getTime() + (cursor ? 0 : SIX_HOURS)),
          },
        });
        if (!owned.count) throw new ConflictError("Tracking changed during import.");
        return {
          imported: await saveNativePosts(
            tx,
            userId,
            accountId,
            account.platform,
            page.posts.filter((post) => Date.parse(post.publishedAt) >= cutoff.getTime()),
          ),
          hasMore: Boolean(cursor),
        };
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (error instanceof NativeBudgetInFlight) {
      // Another connection is still reserving its maximum page. Retry after it settles.
      await prisma.nativePostImport.updateMany({
        where: { accountId, lease },
        data: { lease: null, leaseUntil: null, lastError: null, nextCheckAt: new Date(Date.now() + 120_000) },
      });
      return { imported: 0, hasMore: true };
    }
    const message = error instanceof BadRequestError || error instanceof ForbiddenError ? error.message : GENERIC_ERROR;
    await prisma.nativePostImport.updateMany({
      where: { accountId, lease },
      data: {
        lease: null,
        leaseUntil: null,
        cursor: null,
        lastError: message,
        nextCheckAt: new Date(Date.now() + SIX_HOURS),
      },
    });
    throw error;
  }
}

export async function runNativePostTracking() {
  const now = new Date();
  const due = await prisma.nativePostImport.findMany({
    take: 4,
    where: { nextCheckAt: { lte: now }, OR: [{ lease: null }, { leaseUntil: { lt: now } }] },
    orderBy: [{ nextCheckAt: "asc" }, { accountId: "asc" }],
    select: { account: { select: { id: true, userId: true, workspaceId: true } } },
  });
  const outcomes = await Promise.allSettled(
    due.map(({ account }) => importNativePosts(account.userId, account.workspaceId, account.id)),
  );
  const failure = outcomes.find((outcome) => outcome.status === "rejected");
  if (failure) throw failure.reason;
}
