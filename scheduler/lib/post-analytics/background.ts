import { Feature } from "@prisma/client";

import { platformGrantWhere } from "@/lib/feature-platforms";
import { usersWithFeature } from "@/lib/features";
import { createLogger, serializeError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

import { backgroundRefreshEnabled, backgroundRefreshPlatforms } from "./config";
import { beforeDeadline, DeadlineExceededError } from "./deadline";
import { ensureAnalyticsRows, refreshAccountAnalytics, refreshPostAnalytics, type RefreshOutcome } from "./service";

const log = createLogger("post-analytics:background");

/** Posts older than this are only refreshed on demand. */
const SEED_WINDOW_MS = 90 * 24 * 60 * 60_000;
/** Default time the dispatcher waits for the whole job (seeding, post reads and follower lookups). */
const DEFAULT_BUDGET_MS = 20_000;
/** Share of the budget kept for follower lookups so post reads cannot starve them. */
const ACCOUNT_SHARE = 0.25;

export interface BackgroundAnalyticsResult {
  skipped: boolean;
  /** The job ran out of time; whatever was still running finishes or is retried later. */
  timedOut: boolean;
  seededPosts: number;
  posts: RefreshOutcome;
  accounts: number;
}

/**
 * Keeps analytics of recent posts fresh between visits. Runs after the
 * scheduled-post dispatcher. The caller waits at most `budgetMs` for the whole
 * job: seeding, due-row queries, provider calls that hang and their cleanup.
 * Work still running at the deadline starts no new provider call and leaves
 * nothing that blocks a retry (rows are leased, writes are idempotent), so the
 * next run picks up whatever is left.
 */
export async function runBackgroundAnalyticsRefresh(
  options: { budgetMs?: number } = {},
): Promise<BackgroundAnalyticsResult> {
  const result: BackgroundAnalyticsResult = {
    skipped: false,
    timedOut: false,
    seededPosts: 0,
    posts: { refreshed: 0, succeeded: 0, failed: 0, skipped: 0 },
    accounts: 0,
  };
  if (!backgroundRefreshEnabled()) return { ...result, skipped: true };
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const deadline = Date.now() + budgetMs;
  const postDeadline = deadline - Math.round(budgetMs * ACCOUNT_SHARE);

  const job = (async () => {
    result.seededPosts = await seedRecentPosts();
    result.posts = await refreshPostAnalytics({
      limit: 100,
      deadline: postDeadline,
      reason: "background",
      platforms: backgroundRefreshPlatforms(),
    });
    ({ refreshed: result.accounts } = await refreshAccountAnalytics({ limit: 20, reason: "background", deadline }));
  })();
  try {
    await beforeDeadline(job, deadline);
  } catch (error) {
    if (!(error instanceof DeadlineExceededError)) throw error;
    result.timedOut = true;
    log.warn({ budgetMs }, "Background analytics refresh ran out of time; the next run continues");
  }
  // A snapshot: work that outlives the deadline must not change what the caller logs.
  return { ...result, posts: { ...result.posts } };
}

/** Creates missing analytics rows for recently published posts. Idempotent. */
async function seedRecentPosts(): Promise<number> {
  const allowedAccounts = { OR: platformGrantWhere("POST_ANALYTICS") };
  try {
    const posts = await prisma.post.findMany({
      where: {
        user: usersWithFeature(Feature.POST_ANALYTICS),
        status: "published",
        accounts: { some: allowedAccounts },
        publishedAt: { gte: new Date(Date.now() - SEED_WINDOW_MS) },
        // Recently updated posts may have published to more accounts on a retry.
        OR: [{ analytics: { none: {} } }, { updatedAt: { gte: new Date(Date.now() - 2 * 24 * 60 * 60_000) } }],
      },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        userId: true,
        status: true,
        publishedAt: true,
        updatedAt: true,
        accountResults: true,
        accounts: { where: allowedAccounts, select: { id: true, platform: true } },
      },
      take: 200,
    });
    await ensureAnalyticsRows(posts);
    return posts.length;
  } catch (error) {
    log.warn({ err: serializeError(error) }, "Could not seed post analytics rows");
    return 0;
  }
}
