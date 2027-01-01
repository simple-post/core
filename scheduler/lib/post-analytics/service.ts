import { randomUUID } from "node:crypto";

import { Prisma, Feature } from "@prisma/client";
import { getAccountAnalytics, getPostAnalytics, type Platform } from "@simple-post/sdk";
import {
  computeEngagements,
  normalizeAccountMetrics,
  normalizePostMetrics,
  PLATFORM_ANALYTICS_CAPABILITIES,
  supportsAccountAnalytics,
  type AccountAnalyticsResponse,
  type PostAnalytics as SdkPostAnalytics,
  type PostMetrics,
} from "@simple-post/sdk/analytics";
import { mapPlatformName } from "@simple-post/sdk/platform-names";

import { isPreviewOnlyConnectedAccount } from "@/lib/accounts/account-state";
import { meterXRequests } from "@/lib/analytics/x-requests";
import { featurePlatforms, intersectPlatforms, platformGrantWhere } from "@/lib/feature-platforms";
import { usersWithFeature } from "@/lib/features";
import { createLogger, serializeError } from "@/lib/logger";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { persistRefreshedCredentials } from "@/lib/posting";
import { reloadAccountSecrets, withAccountLock } from "@/lib/posting/account-lock";
import { buildPostOptions } from "@/lib/posting/credentials";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import type { ConnectedAccount } from "@/types";

import { backgroundRefreshPlatforms, startOfUtcDay, xDailyPostReadLimit } from "./config";
import { beforeDeadline, DeadlineExceededError, deadlineSignal, pastDeadline } from "./deadline";
import { ACCOUNT_ANALYTICS_TTL_MS, canForceRefresh, isStale, nextRefreshAt, snapshotIntervalMs } from "./freshness";
import { analyticsAccountReadiness, PAUSED_ANALYTICS_PLATFORMS } from "./permissions";
import { analyticsSeedsForPost, analyticsTargetFor, type AnalyticsSourcePost } from "./targets";

const log = createLogger("post-analytics");

/** Leases protect a row from being read twice by overlapping refreshes (tabs, replicas, cron). */
const LEASE_MS = 2 * 60_000;
/** Concurrent connected accounts refreshed at once. */
const ACCOUNT_CONCURRENCY = 3;
const PLATFORMS_WITHOUT_POST_ANALYTICS = [
  ...PAUSED_ANALYTICS_PLATFORMS,
  ...Object.entries(PLATFORM_ANALYTICS_CAPABILITIES)
    .filter(([, capability]) => !capability.posts)
    .map(([platform]) => platform),
];

/** Posts updated this recently are re-seeded even when they already have analytics rows. */
const RECENT_UPDATE_WINDOW_MS = 2 * 24 * 60 * 60_000;
/** INT columns are 32-bit; clamp absurd provider values instead of failing the write. */
const MAX_INT = 2_147_483_647;

export const METRIC_COLUMNS = [
  "views",
  "reach",
  "likes",
  "comments",
  "shares",
  "quotes",
  "saves",
  "clicks",
  "profileVisits",
  "follows",
  "watchTimeSeconds",
  "averageWatchTimeSeconds",
] as const satisfies readonly (keyof PostMetrics)[];

type MetricColumns = { [K in (typeof METRIC_COLUMNS)[number]]: number | null } & { engagements: number | null };

export interface RefreshOutcome {
  /** Rows that were read from providers in this call. */
  refreshed: number;
  /** Rows read successfully. */
  succeeded: number;
  /** Rows whose read failed (status other than ok). */
  failed: number;
  /** Rows skipped because they were fresh, leased elsewhere, or past the deadline. */
  skipped: number;
}

const emptyOutcome = (): RefreshOutcome => ({ refreshed: 0, succeeded: 0, failed: 0, skipped: 0 });

function clampInt(value: number | undefined): number | null {
  if (value === undefined) return null;
  return Math.min(MAX_INT, Math.max(0, Math.round(value)));
}

export function metricColumnsFromMetrics(metrics: PostMetrics): MetricColumns {
  const normalized = normalizePostMetrics(metrics as Record<string, unknown>);
  return {
    views: clampInt(normalized.views),
    reach: clampInt(normalized.reach),
    likes: clampInt(normalized.likes),
    comments: clampInt(normalized.comments),
    shares: clampInt(normalized.shares),
    quotes: clampInt(normalized.quotes),
    saves: clampInt(normalized.saves),
    clicks: clampInt(normalized.clicks),
    profileVisits: clampInt(normalized.profileVisits),
    follows: clampInt(normalized.follows),
    watchTimeSeconds: normalized.watchTimeSeconds ?? null,
    averageWatchTimeSeconds: normalized.averageWatchTimeSeconds ?? null,
    engagements: clampInt(computeEngagements(normalized)),
  };
}

export function metricsFromColumns(row: Partial<Record<keyof MetricColumns, number | null>>): PostMetrics {
  const metrics: PostMetrics = {};
  for (const column of METRIC_COLUMNS) {
    const value = row[column];
    if (typeof value === "number") metrics[column] = value;
  }
  return metrics;
}

/**
 * Creates analytics rows for every successfully published account of the
 * given posts (idempotent). Rows for platforms without post analytics are
 * still created so the UI can explain why no numbers are shown.
 */
export async function ensureAnalyticsRows(posts: AnalyticsSourcePost[]): Promise<void> {
  const seeds = posts.flatMap((post) => analyticsSeedsForPost(post));
  if (seeds.length === 0) return;

  await prisma.postAnalytics.createMany({
    data: seeds.map((seed) => ({
      ...seed,
      sourcePostId: seed.platformPostId,
      status: PLATFORMS_WITHOUT_POST_ANALYTICS.includes(seed.platform) ? "unsupported" : "pending",
      nextRefreshAt: PLATFORMS_WITHOUT_POST_ANALYTICS.includes(seed.platform)
        ? new Date("9999-01-01T00:00:00Z")
        : new Date(),
    })),
    skipDuplicates: true,
  });

  // A retried publish can replace an account's platform post id; follow it. Compare with
  // the id the row was seeded from, not platformPostId, which a read may have resolved
  // (e.g. a TikTok upload id → its public video id).
  const existing = await prisma.postAnalytics.findMany({
    where: { postId: { in: [...new Set(seeds.map((seed) => seed.postId))] } },
    select: { id: true, postId: true, accountId: true, sourcePostId: true },
  });
  const byKey = new Map(existing.map((row) => [`${row.postId}:${row.accountId}`, row]));
  for (const seed of seeds) {
    const row = byKey.get(`${seed.postId}:${seed.accountId}`);
    if (row && row.sourcePostId !== seed.platformPostId && !PAUSED_ANALYTICS_PLATFORMS.includes(seed.platform)) {
      await prisma.postAnalytics.update({
        where: { id: row.id },
        data: {
          sourcePostId: seed.platformPostId,
          platformPostId: seed.platformPostId,
          status: "pending",
          nextRefreshAt: new Date(),
          failureCount: 0,
        },
      });
    }
  }
}

/** Published (or partially published) posts of a user that may need analytics rows. */
export async function ensureAnalyticsRowsForUser(
  userId: string,
  options: { since?: Date; postIds?: string[]; limit?: number; workspaceId?: string | null; platforms?: string[] } = {},
): Promise<void> {
  const platforms = intersectPlatforms(await featurePlatforms(userId, "POST_ANALYTICS"), options.platforms);
  const accounts = { userId, workspaceId: options.workspaceId ?? null, platform: { in: platforms } };
  const posts = await prisma.post.findMany({
    where: {
      userId,
      status: { in: ["published", "failed"] },
      accounts: { some: accounts },
      ...(options.postIds ? { id: { in: options.postIds } } : {}),
      ...(options.since
        ? { OR: [{ publishedAt: { gte: options.since } }, { updatedAt: { gte: options.since } }] }
        : {}),
      // Posts with rows are skipped, except recently updated ones: a retry can publish
      // to accounts that failed before, and those accounts need rows too.
      ...(options.postIds
        ? {}
        : {
            AND: [
              {
                OR: [
                  { analytics: { none: { platform: { in: platforms } } } },
                  { updatedAt: { gte: new Date(Date.now() - RECENT_UPDATE_WINDOW_MS) } },
                ],
              },
            ],
          }),
    },
    select: {
      id: true,
      userId: true,
      status: true,
      publishedAt: true,
      updatedAt: true,
      accountResults: true,
      accounts: { where: accounts, select: { id: true, platform: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: options.limit ?? 500,
  });
  await ensureAnalyticsRows(posts);
}

interface ClaimedRow {
  id: string;
  userId: string;
  postId: string;
  accountId: string;
  platform: string;
  platformPostId: string;
  sourcePostId: string;
  publishedAt: Date;
  status: string;
  failureCount: number;
  fetchedAt: Date | null;
  xReadReservedAt: Date | null;
  leaseToken: string | null;
}

/**
 * Refreshes analytics rows that are due (or, with `force`, all requested rows
 * outside the forced-refresh floor). Rows are claimed with a lease so
 * concurrent callers never read the same post twice. Never throws for
 * provider errors; those are stored on the row.
 */
export async function refreshPostAnalytics(params: {
  userId?: string;
  rowIds?: string[];
  workspaceId?: string | null;
  postIds?: string[];
  force?: boolean;
  limit?: number;
  /** Stop starting new account batches after this many milliseconds. */
  budgetMs?: number;
  /**
   * Hard stop (epoch ms): no account batch starts after it, and batches still
   * waiting on a provider are abandoned at it and backed off. Used by the
   * background job, which must not hold up the scheduled-post dispatcher.
   */
  deadline?: number;
  reason?: "manual" | "background";
  /** Only refresh these platforms / skip these platforms. */
  platforms?: { include?: string[]; exclude?: string[] };
  /** Only rows of these connected accounts. */
  accountIds?: string[];
  /** Only rows of posts published at or after this time. */
  publishedAfter?: Date;
}): Promise<RefreshOutcome> {
  const now = new Date();
  const limit = params.limit ?? 200;
  const outcome = emptyOutcome();
  // A job that is already out of time must not even claim rows.
  if (pastDeadline(params.deadline)) return outcome;

  const candidates = await prisma.postAnalytics.findMany({
    where: {
      ...(params.reason === "background"
        ? { user: usersWithFeature(Feature.POST_ANALYTICS), OR: platformGrantWhere("POST_ANALYTICS") }
        : {}),
      ...(params.userId
        ? {
            userId: params.userId,
            account: { workspaceId: params.workspaceId ?? null },
          }
        : {}),
      // X metrics arrive in the bounded timeline read, including for manual per-post views.
      AND: [{ OR: [{ platform: { notIn: ["x", "twitter"] } }, { post: { importedNativeAccountId: null } }] }],
      ...(params.rowIds ? { id: { in: params.rowIds } } : {}),
      ...(params.postIds ? { postId: { in: params.postIds } } : {}),
      ...(params.accountIds ? { accountId: { in: params.accountIds } } : {}),
      // Platforms without post analytics are never read; every other row, including ones
      // that reported "unsupported" for a while (e.g. preview accounts), is retried on schedule.
      platform: { notIn: PLATFORMS_WITHOUT_POST_ANALYTICS },
      ...(params.publishedAfter ? { publishedAt: { gte: params.publishedAfter } } : {}),
      ...(params.platforms?.include || params.platforms?.exclude
        ? {
            platform: {
              ...(params.platforms.include ? { in: params.platforms.include } : {}),
              notIn: [...PLATFORMS_WITHOUT_POST_ANALYTICS, ...(params.platforms.exclude ?? [])],
            },
          }
        : {}),
      ...(params.force || params.rowIds || params.postIds ? {} : { nextRefreshAt: { lte: now } }),
    },
    include: { account: { select: { updatedAt: true } } },
    orderBy: [{ nextRefreshAt: "asc" }],
    take: params.rowIds || params.postIds ? undefined : limit,
  });

  const due = candidates.filter((row) =>
    params.force ? canForceRefresh(row, now) : isStale(row, row.account ?? undefined, now),
  );
  outcome.skipped += candidates.length - due.length;
  if (due.length === 0) return outcome;

  const leaseToken = randomUUID();
  await prisma.postAnalytics.updateMany({
    where: {
      id: { in: due.slice(0, limit).map((row) => row.id) },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
    },
    data: { leaseToken, leaseUntil: new Date(now.getTime() + LEASE_MS) },
  });
  const claimed: ClaimedRow[] = await prisma.postAnalytics.findMany({ where: { leaseToken } });
  outcome.skipped += due.length - claimed.length;
  if (claimed.length === 0) return outcome;

  const byAccount = new Map<string, ClaimedRow[]>();
  for (const row of claimed) byAccount.set(row.accountId, [...(byAccount.get(row.accountId) ?? []), row]);

  const startCutoff = params.deadline ?? Date.now() + (params.budgetMs ?? 25_000);
  const groups = [...byAccount.entries()];
  let next = 0;
  const runners = Array.from({ length: Math.min(ACCOUNT_CONCURRENCY, groups.length) }, async () => {
    while (next < groups.length) {
      const [accountId, rows] = groups[next++];
      if (Date.now() >= startCutoff) {
        await releaseLease(rows, leaseToken);
        outcome.skipped += rows.length;
        continue;
      }
      const unsentXReservations = new Set<string>();
      try {
        const results = await beforeDeadline(
          refreshAccountRows(accountId, rows, params.reason ?? "manual", params.deadline, unsentXReservations),
          params.deadline,
        );
        for (const result of results) {
          outcome.refreshed += 1;
          if (result.status === "ok") outcome.succeeded += 1;
          else outcome.failed += 1;
        }
      } catch (error) {
        const timedOut = error instanceof DeadlineExceededError;
        if (timedOut)
          log.warn(
            { accountId, platform: rows[0]?.platform, postCount: rows.length },
            "Post analytics provider did not answer before the deadline",
          );
        else log.error({ err: serializeError(error), accountId }, "Post analytics refresh failed for account");
        // Back off so a broken or hanging account cannot occupy the front of the queue on every
        // run. Clearing the lease also makes a late provider answer a no-op (storeResults
        // only writes rows that still carry this lease).
        await storeResults(
          rows,
          rows.map((row) =>
            failure(
              row.platform as Platform,
              row.platformPostId,
              "error",
              timedOut
                ? "The platform took too long to answer. SimplePost will try again later."
                : "SimplePost could not read analytics for this account. It will try again later.",
              new Date().toISOString(),
            ),
          ),
          { keepFetchedAt: true, unsentXReservations, backgroundTimeout: timedOut && params.reason === "background" },
        ).catch(() => releaseLease(rows, leaseToken));
        outcome.failed += rows.length;
      }
    }
  });
  await Promise.all(runners);
  return outcome;
}

async function releaseLease(rows: ClaimedRow[], leaseToken: string): Promise<void> {
  await prisma.postAnalytics.updateMany({
    where: { id: { in: rows.map((row) => row.id) }, leaseToken },
    data: { leaseToken: null, leaseUntil: null },
  });
}

async function loadConnectedAccount(accountId: string): Promise<ConnectedAccount | null> {
  const stored = await prisma.connectedAccount.findUnique({ where: { id: accountId } });
  return stored ? (decryptConnectedAccountSecrets(stored) as ConnectedAccount) : null;
}

/** Reads one account's rows from the provider and stores the results. */
async function refreshAccountRows(
  accountId: string,
  claimedRows: ClaimedRow[],
  reason: "manual" | "background",
  deadline: number | undefined,
  unsentXReservations: Set<string>,
): Promise<SdkPostAnalytics[]> {
  let rows = claimedRows;
  const account = await loadConnectedAccount(accountId);
  const platform = mapPlatformName(rows[0].platform) as Platform;
  const now = () => new Date().toISOString();

  if (!account) {
    const results = rows.map((row) =>
      failure(platform, row.platformPostId, "error", "The account was disconnected.", now()),
    );
    await storeResults(rows, results);
    return results;
  }

  const readiness = analyticsAccountReadiness(account);
  if (!readiness.ready) {
    const results = rows.map((row) =>
      failure(platform, row.platformPostId, readiness.status, readiness.message, now()),
    );
    await storeResults(rows, results);
    return results;
  }

  // Older TikTok reads cached rounded int64 IDs on a miss. Resolve the original
  // upload again so only a verified video ID replaces the cached value.
  if (platform === "tiktok") {
    rows = rows.map((row) =>
      (row.status === "not_found" || row.status === "pending") &&
      /^[vp]_pub_/u.test(row.sourcePostId) &&
      /^\d{16,}00$/u.test(row.platformPostId)
        ? { ...row, platformPostId: row.sourcePostId }
        : row,
    );
  }
  const posts = await prisma.post.findMany({
    where: { id: { in: [...new Set(rows.map((row) => row.postId))] } },
    select: { id: true, accountResults: true, media: { select: { type: true } } },
  });
  const postsById = new Map(posts.map((post) => [post.id, post]));

  // The account lock only covers the credential refresh. Provider reads can take a
  // while (one request per post on several platforms) and must not hold up publishing.
  const credentials = await freshCredentials(account, reason, deadline);
  if ("error" in credentials) {
    const results = rows.map((row) =>
      failure(platform, row.platformPostId, "credentials_error", credentials.error, now()),
    );
    await storeResults(rows, results);
    return results;
  }
  // A credential refresh can outlast the caller's deadline. The caller has moved on by
  // then, so no provider call may start.
  if (pastDeadline(deadline)) throw new DeadlineExceededError();

  // Rows whose X read this call reserved; released again if no billed read happens.
  const xReservations: ClaimedRow[] = [];
  // The UTC day each row's read is reserved for, by row id.
  const xReservedDay = new Map<string, number>();
  if (platform === "x") {
    // Reserved right before the request, so each read is charged to the UTC day it is sent.
    const budget = await reserveXReads(account.userId, rows, deadline, unsentXReservations);
    if (budget.deferred.length > 0) await deferUntilTomorrow(budget.deferred);
    if (budget.allowed.length === 0) return [];
    rows = budget.allowed;
    xReservations.push(...budget.reserved);
    for (const row of budget.allowed) xReservedDay.set(row.id, budget.dayStart.getTime());
    if (pastDeadline(deadline)) {
      await releaseXReservations(xReservations);
      throw new DeadlineExceededError();
    }
  }

  const options = meterXRequests(buildPostOptions(credentials.account), credentials.account.userId);
  if (platform === "x" && options.x) {
    // X sends up to three requests per batch. A post in a request sent after UTC midnight
    // is read on the new day, so it is reserved again (or deferred) unless this call has
    // already reserved it for that day. Checked per post: each request reads different posts.
    const rowsByPostId = new Map(rows.map((row) => [row.platformPostId, row]));
    (options.x as { beforeAnalyticsRead?: XReadGate }).beforeAnalyticsRead = async (postIds) => {
      const today = startOfUtcDay(new Date()).getTime();
      const requested = postIds.flatMap((postId) => rowsByPostId.get(postId) ?? []);
      const stale = requested.filter((row) => xReservedDay.get(row.id) !== today);
      if (stale.length > 0) {
        const budget = await reserveXReads(account.userId, stale, deadline, unsentXReservations);
        if (budget.deferred.length > 0) await deferUntilTomorrow(budget.deferred);
        xReservations.push(...budget.reserved);
        for (const row of stale) xReservedDay.delete(row.id);
        for (const row of budget.allowed) xReservedDay.set(row.id, budget.dayStart.getTime());
      }
      if (pastDeadline(deadline)) throw new DeadlineExceededError();
      const current = startOfUtcDay(new Date()).getTime();
      const send = requested.filter((row) => xReservedDay.get(row.id) === current);
      // Once admitted at the HTTP boundary, an interrupted request may still be billed.
      for (const row of send) unsentXReservations.delete(row.id);
      return send.map((row) => row.platformPostId);
    };
  }

  // Cancels requests still running at the deadline and stops the SDK from starting more.
  const signal = deadlineSignal(deadline);
  const response = await getPostAnalytics({
    platform,
    targets: rows.map((row) => analyticsTargetFor(row, postsById.get(row.postId))),
    options,
    signal,
  });
  // Report the timeout through lease cleanup, which returns only the X reservations
  // for requests that never started.
  if (signal?.aborted) throw new DeadlineExceededError();
  if (response.refreshedCredentials) {
    // Should not happen (no refresh material is passed), but never lose rotated tokens.
    await withAccountLock(account.id, () =>
      persistRefreshedCredentials(credentials.account, response.refreshedCredentials!, log),
    );
  }

  await releaseXReservations(
    xReservations.filter((row) => {
      if (unsentXReservations.has(row.id)) return true;
      const status = resultFor(row, rows, response.results)?.status;
      return status !== undefined && X_UNBILLED_STATUSES.has(status);
    }),
  );
  await storeResults(rows, response.results);
  return response.results;
}

function resultFor(row: ClaimedRow, rows: ClaimedRow[], results: SdkPostAnalytics[]): SdkPostAnalytics | undefined {
  return results.find((candidate) => candidate.postId === row.platformPostId) ?? results[rows.indexOf(row)];
}

/** Read outcomes that never reached X (credentials, permissions), so X did not bill them. */
const X_UNBILLED_STATUSES = new Set<string>(["credentials_error", "missing_permission", "unsupported"]);

/**
 * Splits X rows into those within today's per-user read budget and those that
 * must wait. Posts already read (and billed) today are free to read again (X
 * bills each post at most once per UTC day), so they never consume budget.
 *
 * Every billed read is recorded in `xReadReservedAt` before its provider call.
 * That column is separate from the work lease: a leased row whose read has not
 * been reserved never counts. Counting and reserving run in one transaction
 * under a per-user PostgreSQL advisory lock, so concurrent refreshes on any
 * number of scheduler replicas cannot both spend the same remaining budget.
 */
async function applyXDailyBudget(
  userId: string,
  rows: ClaimedRow[],
  dayStart: Date,
  deadline: number | undefined,
  unsentXReservations: Set<string>,
): Promise<XBudget> {
  const billedToday = (row: ClaimedRow) => Boolean(row.xReadReservedAt && row.xReadReservedAt >= dayStart);
  const leaseToken = rows[0]?.leaseToken;
  if (!leaseToken) return { allowed: [], deferred: [], reserved: [], dayStart };

  const { owned, reservedIds } = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`x-analytics-budget:${userId}`}, 0))::text`,
      );
      // Waiting for the budget lock can outlast the caller's deadline; reserve nothing then.
      if (pastDeadline(deadline)) throw new DeadlineExceededError();
      // A row whose lease was lost meanwhile (a timeout cleanup ran) is no longer ours to read.
      const leased = await tx.postAnalytics.findMany({
        where: { id: { in: rows.map((row) => row.id) }, leaseToken },
        select: { id: true },
      });
      const ownedIds = new Set(leased.map((row) => row.id));
      const unread = rows.filter((row) => ownedIds.has(row.id) && !billedToday(row));
      if (unread.length === 0) return { owned: ownedIds, reservedIds: new Set<string>() };
      const used = await tx.postAnalytics.count({
        where: { userId, platform: "x", xReadReservedAt: { gte: dayStart } },
      });
      const granted = unread.slice(0, Math.max(0, xDailyPostReadLimit() - used));
      if (pastDeadline(deadline)) throw new DeadlineExceededError();
      // Record the writes before awaiting them. Timeout cleanup can run before
      // this transaction returns, and must clear any unsent reservation with its lease.
      for (const row of granted) unsentXReservations.add(row.id);
      const updated =
        granted.length === 0
          ? []
          : await tx.postAnalytics.updateManyAndReturn({
              where: { id: { in: granted.map((row) => row.id) }, leaseToken },
              data: { xReadReservedAt: new Date() },
              select: { id: true },
            });
      return { owned: ownedIds, reservedIds: new Set(updated.map((row) => row.id)) };
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
  const mine = rows.filter((row) => owned.has(row.id));
  const reserved = mine.filter((row) => reservedIds.has(row.id));
  return {
    allowed: [...mine.filter((row) => billedToday(row)), ...reserved],
    deferred: mine.filter((row) => !billedToday(row) && !reservedIds.has(row.id)),
    reserved,
    dayStart,
  };
}

/** See the SDK's XOptionsWithCredentials.beforeAnalyticsRead. */
type XReadGate = (postIds: string[]) => Promise<string[]>;

interface XBudget {
  allowed: ClaimedRow[];
  deferred: ClaimedRow[];
  reserved: ClaimedRow[];
  /** The UTC day the reservations count against. */
  dayStart: Date;
}

/**
 * Applies the daily X budget for the current UTC day. A reservation that
 * completes after UTC midnight belongs to a day that has ended, so it is
 * returned and the budget is applied again for the new day.
 */
async function reserveXReads(
  userId: string,
  rows: ClaimedRow[],
  deadline: number | undefined,
  unsentXReservations: Set<string>,
): Promise<XBudget> {
  for (;;) {
    const dayStart = startOfUtcDay(new Date());
    const budget = await applyXDailyBudget(userId, rows, dayStart, deadline, unsentXReservations);
    if (startOfUtcDay(new Date()).getTime() === dayStart.getTime()) return budget;
    await releaseXReservations(budget.reserved);
  }
}

/**
 * Returns budget reserved for X reads that were not sent or that X did not
 * bill. Only while this worker still holds the rows' lease: once a timeout
 * cleared it, a retry may already be relying on the reservation (a post read
 * today is free to read again), so a late answer must leave it alone.
 */
function leaseTokens(rows: ClaimedRow[]): string[] {
  return [...new Set(rows.flatMap((row) => (row.leaseToken ? [row.leaseToken] : [])))];
}

async function releaseXReservations(rows: ClaimedRow[]): Promise<void> {
  const byLease = new Map<string, string[]>();
  for (const row of rows) {
    if (row.leaseToken) byLease.set(row.leaseToken, [...(byLease.get(row.leaseToken) ?? []), row.id]);
  }
  for (const [leaseToken, ids] of byLease) {
    await prisma.postAnalytics.updateMany({
      where: { id: { in: ids }, leaseToken },
      data: { xReadReservedAt: null },
    });
  }
}

async function deferUntilTomorrow(rows: ClaimedRow[]): Promise<void> {
  const tomorrow = new Date(startOfUtcDay(new Date()).getTime() + 24 * 60 * 60_000);
  const limit = xDailyPostReadLimit();
  // Only rows this worker still holds; another worker's lease (or a stored timeout) wins.
  await prisma.postAnalytics.updateMany({
    where: { id: { in: rows.map((row) => row.id) }, leaseToken: { in: leaseTokens(rows) } },
    data: {
      nextRefreshAt: tomorrow,
      leaseToken: null,
      leaseUntil: null,
      // Keep the previous numbers visible; only explain why they are not newer.
      message:
        limit === 0
          ? "X analytics are turned off on this SimplePost installation."
          : `The daily X analytics limit (${limit} posts) was reached. Numbers refresh again tomorrow.`,
    },
  });
}

async function freshCredentials(
  account: ConnectedAccount,
  reason: "manual" | "background",
  deadline: number | undefined,
): Promise<{ account: ConnectedAccount } | { error: string }> {
  return withAccountLock(account.id, async () => {
    // A publish can hold the lock past the caller's deadline. The caller has moved on
    // by then, so no OAuth refresh may start either.
    if (pastDeadline(deadline)) throw new DeadlineExceededError();
    const fresh = await reloadAccountSecrets(account);
    if (pastDeadline(deadline)) throw new DeadlineExceededError();
    // Waiting for the credential lock can take the remaining time too: the token request
    // itself is checked against the deadline.
    const signal = deadlineSignal(deadline);
    try {
      const refreshResult = await refreshConnectedAccountIfNeeded(fresh, { reason, signal });
      return refreshResult.error ? { error: refreshResult.error } : { account: refreshResult.account };
    } catch (error) {
      if (signal?.aborted) throw new DeadlineExceededError();
      throw error;
    }
  });
}

function failure(
  platform: Platform,
  postId: string,
  status: SdkPostAnalytics["status"],
  message: string,
  fetchedAt: string,
): SdkPostAnalytics {
  return { platform, postId, status, metrics: {}, message, fetchedAt };
}

async function storeResults(
  rows: ClaimedRow[],
  results: SdkPostAnalytics[],
  options: { keepFetchedAt?: boolean; backgroundTimeout?: boolean; unsentXReservations?: ReadonlySet<string> } = {},
): Promise<void> {
  const now = new Date();
  for (const row of rows) {
    const result = resultFor(row, rows, results);
    if (!result) continue;
    const ok = result.status === "ok";
    const failureCount = ok ? 0 : row.failureCount + (result.deferred ? 0 : 1);
    const columns = ok ? metricColumnsFromMetrics(result.metrics) : undefined;

    try {
      const updated = await prisma.postAnalytics.updateMany({
        where: { id: row.id, leaseToken: row.leaseToken },
        data: {
          status: result.status,
          message: result.message ?? null,
          ...columns,
          ...(ok
            ? {
                platformMetrics: result.platformMetrics
                  ? (result.platformMetrics as Prisma.InputJsonValue)
                  : Prisma.DbNull,
              }
            : {}),
          ...(result.resolvedPostId && result.resolvedPostId !== row.platformPostId
            ? { platformPostId: result.resolvedPostId }
            : {}),
          ...(options.keepFetchedAt ? {} : { fetchedAt: now }),
          ...(options.unsentXReservations?.has(row.id) ? { xReadReservedAt: null } : {}),
          failureCount,
          nextRefreshAt: nextRefreshAt({
            publishedAt: row.publishedAt,
            status: result.status,
            failureCount,
            deferred: result.deferred,
            backgroundTimeoutPlatform: options.backgroundTimeout ? row.platform : undefined,
            now,
          }),
          leaseToken: null,
          leaseUntil: null,
        },
      });
      // A lost lease means another worker owns the row now; its read wins.
      if (columns && updated.count === 1) await maybeSnapshot(row, columns, now);
    } catch (error) {
      log.error({ err: serializeError(error), analyticsId: row.id }, "Could not store post analytics");
    }
  }
}

async function maybeSnapshot(row: ClaimedRow, columns: MetricColumns, now: Date): Promise<void> {
  const latest = await prisma.postAnalyticsSnapshot.findFirst({
    where: { analyticsId: row.id },
    orderBy: { capturedAt: "desc" },
    select: { id: true, capturedAt: true },
  });
  const interval = snapshotIntervalMs(row.publishedAt, now);
  // Fixed clock buckets (hour/day): refreshes inside the same bucket update its snapshot;
  // the next bucket always gets a new one, so history accumulates.
  const bucket = (date: Date) => Math.floor(date.getTime() / interval);
  if (latest && bucket(latest.capturedAt) === bucket(now)) {
    await prisma.postAnalyticsSnapshot.update({ where: { id: latest.id }, data: { ...columns, capturedAt: now } });
    return;
  }
  await prisma.postAnalyticsSnapshot.create({
    data: { analyticsId: row.id, userId: row.userId, capturedAt: now, ...columns },
  });
}

/* ------------------------------------------------------------------------ */
/* Account-level analytics                                                   */
/* ------------------------------------------------------------------------ */

function utcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/**
 * Captures today's account-level analytics (followers, …) for the user's
 * accounts whose latest snapshot is older than the account TTL.
 */
export async function refreshAccountAnalytics(params: {
  userId?: string;
  accountIds?: string[];
  workspaceId?: string | null;
  force?: boolean;
  limit?: number;
  reason?: "manual" | "background";
  platforms?: string[];
  /** Hard stop (epoch ms): no lookup starts after it and lookups still running are abandoned. */
  deadline?: number;
}): Promise<{ refreshed: number }> {
  if (pastDeadline(params.deadline)) return { refreshed: 0 };
  const now = new Date();
  const ttl = params.force ? 2 * 60_000 : ACCOUNT_ANALYTICS_TTL_MS;
  const cutoff = new Date(now.getTime() - ttl);
  // Select due accounts in the database (no snapshot newer than the TTL, or reconnected
  // after a failed read), least recently updated first, so a limit never starves others.
  const background = params.reason === "background" ? backgroundRefreshPlatforms() : undefined;
  const platforms = Object.keys(PLATFORM_ANALYTICS_CAPABILITIES).filter(
    (platform) =>
      supportsAccountAnalytics(platform) &&
      !PAUSED_ANALYTICS_PLATFORMS.includes(platform) &&
      (!params.platforms || params.platforms.includes(platform)) &&
      (!background?.include || background.include.includes(platform)) &&
      !background?.exclude?.includes(platform),
  );
  if (platforms.includes("x")) platforms.push("twitter");
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      ...(params.reason === "background"
        ? { user: usersWithFeature(Feature.POST_ANALYTICS), AND: [{ OR: platformGrantWhere("POST_ANALYTICS") }] }
        : {}),
      ...(params.userId ? { userId: params.userId, workspaceId: params.workspaceId ?? null } : {}),
      platform: { in: platforms, mode: "insensitive" },
      ...(params.accountIds ? { id: { in: params.accountIds } } : {}),
      OR: [
        { analyticsSnapshots: { none: { capturedAt: { gte: cutoff } } } },
        { analyticsSnapshots: { some: { capturedAt: { gte: cutoff }, status: { not: "ok" } } } },
      ],
    },
    include: { analyticsSnapshots: { orderBy: { capturedAt: "desc" }, take: 1 } },
    orderBy: { updatedAt: "asc" },
    take: params.limit ?? 50,
  });

  const due = accounts.filter((account) => {
    const latest = account.analyticsSnapshots[0];
    if (!latest) return true;
    if (account.updatedAt > latest.capturedAt && latest.status !== "ok") return true;
    return latest.capturedAt <= cutoff;
  });

  let refreshed = 0;
  let next = 0;
  const runners = Array.from({ length: Math.min(ACCOUNT_CONCURRENCY, due.length) }, async () => {
    while (next < due.length) {
      const stored = due[next++];
      if (pastDeadline(params.deadline)) continue;
      try {
        const account = decryptConnectedAccountSecrets(stored) as ConnectedAccount;
        if (isPreviewOnlyConnectedAccount(account)) continue;
        // Nothing is stored for an abandoned lookup; the account stays due for the next run.
        const result = await beforeDeadline(
          readAccountAnalytics(account, params.reason ?? "manual", params.deadline),
          params.deadline,
        );
        await storeAccountSnapshot(account, result);
        refreshed += 1;
      } catch (error) {
        if (error instanceof DeadlineExceededError)
          log.warn({ accountId: stored.id }, "Account analytics provider did not answer before the deadline");
        else log.error({ err: serializeError(error), accountId: stored.id }, "Account analytics refresh failed");
      }
    }
  });
  await Promise.all(runners);
  return { refreshed };
}

async function readAccountAnalytics(
  account: ConnectedAccount,
  reason: "manual" | "background",
  deadline: number | undefined,
): Promise<AccountAnalyticsResponse> {
  const platform = mapPlatformName(account.platform) as Platform;
  // Like post reads, the account lock only covers the credential refresh. The provider
  // lookup runs outside it so a slow platform never holds up publishing to the account.
  const credentials = await freshCredentials(account, reason, deadline);
  if ("error" in credentials) {
    return {
      platform,
      status: "credentials_error" as const,
      metrics: {},
      message: credentials.error,
      fetchedAt: new Date().toISOString(),
    };
  }
  // As for post reads: no lookup may start once the caller gave up waiting.
  if (pastDeadline(deadline)) throw new DeadlineExceededError();
  const signal = deadlineSignal(deadline);
  const result = await getAccountAnalytics({
    platform,
    options: meterXRequests(buildPostOptions(credentials.account), credentials.account.userId),
    signal,
  });
  // A cancelled lookup is not a result; nothing is stored and the account stays due.
  if (signal?.aborted) throw new DeadlineExceededError();
  if (result.refreshedCredentials) {
    // Should not happen (no refresh material is passed), but never lose rotated tokens.
    await withAccountLock(account.id, () =>
      persistRefreshedCredentials(credentials.account, result.refreshedCredentials!, log),
    );
  }
  return result;
}

async function storeAccountSnapshot(account: ConnectedAccount, result: AccountAnalyticsResponse): Promise<void> {
  const now = new Date();
  const day = utcDay(now);
  const metrics = normalizeAccountMetrics(result.metrics as Record<string, unknown>);
  const ok = result.status === "ok";
  const values = {
    status: result.status,
    message: result.message ?? null,
    capturedAt: now,
    ...(ok
      ? {
          followers: clampInt(metrics.followers),
          following: clampInt(metrics.following),
          posts: clampInt(metrics.posts),
          totalViews: clampInt(metrics.totalViews),
          totalLikes: clampInt(metrics.totalLikes),
          platformMetrics: result.platformMetrics ? (result.platformMetrics as Prisma.InputJsonValue) : Prisma.DbNull,
        }
      : {}),
  };
  await prisma.accountAnalyticsSnapshot.upsert({
    where: { accountId_day: { accountId: account.id, day } },
    create: {
      userId: account.userId,
      accountId: account.id,
      platform: mapPlatformName(account.platform),
      day,
      ...values,
    },
    // A failed read must not wipe numbers captured earlier the same day.
    update: values,
  });
}

/**
 * User-initiated refresh (opening a post, the analytics page, an API/MCP/CLI
 * request): creates missing rows, then reads stale posts within a time budget
 * so the caller gets fresh numbers without waiting on every provider.
 */
export async function refreshAnalyticsForUser(
  userId: string,
  options: {
    since?: Date;
    workspaceId?: string | null;
    postIds?: string[];
    force?: boolean;
    budgetMs?: number;
    limit?: number;
    accounts?: boolean;
    /** Only these platforms (a dashboard drill-down should not read, and pay for, other platforms). */
    platforms?: string[];
    /** Only these connected accounts, for the same reason. */
    accountIds?: string[];
  } = {},
): Promise<{ posts: RefreshOutcome; accounts: number }> {
  const { workspaceId } = options;
  const platforms = intersectPlatforms(await featurePlatforms(userId, "POST_ANALYTICS"), options.platforms);
  const accountIds = options.accountIds?.length ? [...new Set(options.accountIds)] : undefined;
  await ensureAnalyticsRowsForUser(userId, { since: options.since, postIds: options.postIds, workspaceId, platforms });
  const posts = await refreshPostAnalytics({
    userId,
    workspaceId,
    postIds: options.postIds,
    force: options.force,
    limit: options.limit ?? 150,
    budgetMs: options.budgetMs ?? 15_000,
    publishedAfter: options.since,
    reason: "manual",
    ...(platforms ? { platforms: { include: platforms } } : {}),
    accountIds,
  });
  if (options.accounts === false) return { posts, accounts: 0 };
  const accounts = await refreshAccountAnalytics({
    userId,
    force: options.force,
    reason: "manual",
    platforms,
    workspaceId,
    accountIds,
  });
  return { posts, accounts: accounts.refreshed };
}
