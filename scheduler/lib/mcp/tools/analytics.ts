import { PlatformSchema } from "@simple-post/sdk";
import { POST_METRIC_DEFINITIONS, type PostMetric, type PostMetrics } from "@simple-post/sdk/analytics";
import * as z from "zod";

import { intersectPlatforms } from "@/lib/feature-platforms";
import { serverMessage } from "@/lib/i18n/server";
import { splitPlatformSupport } from "@/lib/platform-support";
import { canRefreshAnalytics, requirePostAnalytics } from "@/lib/post-analytics/access";
import { ANALYTICS_GRANULARITIES, resolvePeriod } from "@/lib/post-analytics/periods";
import { analyticsPlatforms } from "@/lib/post-analytics/platform-access";
import { analyticsImplemented, withoutAnalytics } from "@/lib/post-analytics/platform-support";
import {
  getAccountsAnalytics,
  getAnalyticsSummary,
  getPostAnalyticsView,
  listPostAnalytics,
  SORTABLE_METRICS,
  type AccountAnalyticsOverview,
  type AnalyticsSummary,
  type MetricTotals,
  type PostAnalyticsView,
  type PostSummaryItem,
} from "@/lib/post-analytics/query";
import {
  AccountAnalyticsOverviewSchema,
  analyticsRefreshRequestSchema,
  AnalyticsModeSchema,
  AnalyticsRefreshResponseSchema,
  AnalyticsPeriodSchema,
  AnalyticsSummarySchema,
  publicationFilterShape,
  validateMetricFilter,
  PostAnalyticsSchema,
  PostSummaryItemSchema,
} from "@/lib/post-analytics/schemas";
import {
  ensureAnalyticsRowsForUser,
  refreshAccountAnalytics,
  refreshAnalyticsForUser,
} from "@/lib/post-analytics/service";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/utils/errors";

import { hasMcpScope } from "../config";
import { platformLabel } from "../format";
import { mcpReconnectUrl, mcpWorkspaceId, resolveMcpWorkspace } from "../workspace-scope";
import { youtubeAnalyticsMessage, youtubeAnalyticsNotice, youtubeAnalyticsNoticeSchema } from "../youtube-analytics";

import type { McpToolAuthContext } from "../server";

/* ------------------------------------------------------------------------ */
/* Schemas                                                                   */
/* ------------------------------------------------------------------------ */

const RefreshSchema = z
  .enum(["auto", "none", "force"])
  .default("auto")
  .describe(
    "auto (default): refresh stale numbers from the platforms first (time-bounded). none: cached numbers only, fastest. force: re-read everything not read in the last two minutes — only when the user explicitly asks for the very latest numbers.",
  );

const filterShape = {
  ...publicationFilterShape,
  workspaceId: mcpWorkspaceId,
  period: AnalyticsPeriodSchema.default("last_30d"),
  from: z
    .string()
    .optional()
    .describe("Custom period start (YYYY-MM-DD or ISO datetime). Setting from/to makes the period custom."),
  to: z.string().optional().describe("Custom period end (YYYY-MM-DD is inclusive)."),
  timeZone: z
    .string()
    .optional()
    .describe("The user's IANA timezone (e.g. Europe/Berlin) for calendar periods, buckets and best posting times."),
  platforms: z.array(PlatformSchema).max(11).optional().describe("Only these platforms."),
  accountIds: z.array(z.string()).max(50).optional().describe("Only these connected account IDs from list_accounts."),
  mode: AnalyticsModeSchema.default("published"),
};

export const getPostAnalyticsSchema = z.object({
  workspaceId: mcpWorkspaceId,
  postIds: z
    .array(z.string())
    .min(1)
    .max(20)
    .describe(
      "Exact SimplePost delivery IDs from list_post_analytics or workspace review history. For personal posts, inspect_posts also returns these IDs.",
    ),
  refresh: RefreshSchema,
});

export const getPostAnalyticsOutputSchema = z.object({
  kind: z.literal("post_analytics"),
  youtubeAnalytics: youtubeAnalyticsNoticeSchema.optional(),
  posts: z.array(PostAnalyticsSchema),
  notFound: z.array(z.string()).describe("Post IDs that do not exist for this user."),
});

export const getAnalyticsSummarySchema = z
  .object({
    ...filterShape,
    compare: z.boolean().default(true).describe("Include the previous period of equal length and percentage changes."),
    granularity: z.enum(ANALYTICS_GRANULARITIES).optional().describe("Timeline bucket size (auto by default)."),
    topLimit: z.number().int().min(0).max(50).default(5).describe("How many top posts to include."),
    topSortBy: z.enum(SORTABLE_METRICS).default("engagements").describe("Metric used to rank top posts."),
    refresh: RefreshSchema,
  })
  .superRefine(validateMetricFilter);

export const getAnalyticsSummaryOutputSchema = z.object({
  kind: z.literal("analytics_summary"),
  youtubeAnalytics: youtubeAnalyticsNoticeSchema.optional(),
  // Clients that saved an older strict schema reject even optional extra keys.
  summary: AnalyticsSummarySchema.extend({
    filters: AnalyticsSummarySchema.shape.filters.pick({ platforms: true, accountIds: true }),
    byAccount: z.array(
      AnalyticsSummarySchema.shape.byAccount.element.omit({ bestTime: true, observedFollowers: true }),
    ),
  }),
});

export const listPostAnalyticsSchema = z
  .object({
    ...filterShape,
    sortBy: z
      .enum(SORTABLE_METRICS)
      .default("engagements")
      .describe("Ranking metric: views, likes, comments, shares, engagements, engagementRate, publishedAt, …"),
    order: z.enum(["desc", "asc"]).default("desc").describe("desc = best first; asc = weakest first."),
    limit: z.number().int().min(1).max(100).default(10),
    page: z.number().int().min(1).default(1),
    refresh: RefreshSchema,
  })
  .superRefine(validateMetricFilter);

export const listPostAnalyticsOutputSchema = z.object({
  kind: z.literal("post_analytics_list"),
  youtubeAnalytics: youtubeAnalyticsNoticeSchema.optional(),
  period: AnalyticsSummarySchema.shape.period,
  mode: AnalyticsModeSchema,
  posts: z.array(PostSummaryItemSchema),
  pagination: z.object({ page: z.number(), limit: z.number(), total: z.number(), totalPages: z.number() }),
});

export const getAccountAnalyticsSchema = z.object({
  workspaceId: mcpWorkspaceId,
  refresh: RefreshSchema,
  platforms: filterShape.platforms,
});

export const getAccountAnalyticsOutputSchema = z.object({
  kind: z.literal("account_analytics"),
  youtubeAnalytics: youtubeAnalyticsNoticeSchema.optional(),
  accounts: z.array(AccountAnalyticsOverviewSchema),
});

export const refreshAnalyticsSchema = analyticsRefreshRequestSchema.extend({ workspaceId: mcpWorkspaceId });

/* ------------------------------------------------------------------------ */
/* Text formatting (model-facing)                                            */
/* ------------------------------------------------------------------------ */

const number = (value: number | null | undefined) =>
  value === null || value === undefined
    ? "n/a"
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
const percent = (value: number | null | undefined) =>
  value === null || value === undefined ? "n/a" : `${(value * 100).toFixed(value < 0.1 ? 2 : 1)}%`;
const change = (value: number | null | undefined) =>
  value === null || value === undefined
    ? ""
    : ` (${value >= 0 ? "+" : ""}${Math.round(value * 1000) / 10}% vs previous)`;
const date = (iso: string, timeZone = "UTC") =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone }).format(new Date(iso));
const excerpt = (text: string) => {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 77)}…` : flat || "(no text)";
};

function metricList(metrics: PostMetrics): string {
  return (Object.keys(POST_METRIC_DEFINITIONS) as PostMetric[])
    .filter((metric) => metrics[metric] !== undefined)
    .map((metric) => {
      const value = metrics[metric]!;
      const formatted = POST_METRIC_DEFINITIONS[metric].unit === "seconds" ? `${number(value)}s` : number(value);
      return `${POST_METRIC_DEFINITIONS[metric].label.toLowerCase()} ${formatted}`;
    })
    .join(", ");
}

function totalsLine(totals: MetricTotals): string {
  const parts = [metricList(totals.metrics)];
  if (totals.engagements !== null) parts.push(`engagements ${number(totals.engagements)}`);
  if (totals.engagementRate !== null) parts.push(`engagement rate ${percent(totals.engagementRate)}`);
  return parts.filter(Boolean).join(", ") || "no metrics yet";
}

export function formatPostAnalytics(view: PostAnalyticsView): string {
  if (view.notPublished) return `Post ${view.postId}: not published to any account yet, so it has no analytics.`;
  const lines = [
    `Post ${view.postId}${view.publishedAt ? ` (published ${date(view.publishedAt)})` : ""}: ${totalsLine(view.totals)}.`,
  ];
  for (const account of view.accounts) {
    const who = `${platformLabel(account.platform)}${account.username ? ` @${account.username.replace(/^@/, "")}` : ""}`;
    const metrics = metricList(account.metrics);
    lines.push(
      `- ${who}: ${account.status === "ok" ? metrics || "no metrics yet" : `${account.status}${metrics ? ` (last known: ${metrics})` : ""}`}${
        account.message ? ` — ${account.message}` : ""
      }${account.postUrl ? ` ${account.postUrl}` : ""}`,
    );
  }
  if (view.lastUpdatedAt) lines.push(`Updated ${view.lastUpdatedAt}.`);
  return lines.join("\n");
}

function postLine(post: PostSummaryItem, index: number, timeZone: string): string {
  return `${index + 1}. "${excerpt(post.message)}" (${date(post.publishedAt, timeZone)}, ${post.platforms
    .map((platform) => platformLabel(platform))
    .join(" + ")}) — ${totalsLine(post)} [postId ${post.postId}]`;
}

const PERIOD_LABELS: Record<string, string> = {
  last_24h: "the last 24 hours",
  last_7d: "the last 7 days",
  last_30d: "the last 30 days",
  last_90d: "the last 90 days",
  last_365d: "the last 12 months",
  today: "today",
  yesterday: "yesterday",
  this_week: "this week",
  last_week: "last week",
  this_month: "this month",
  last_month: "last month",
  this_quarter: "this quarter",
  last_quarter: "last quarter",
  this_year: "this year",
  last_year: "last year",
  all_time: "all time",
  custom: "a custom period",
};

export function formatSummary(summary: AnalyticsSummary): string {
  const { period } = summary;
  const label = PERIOD_LABELS[period.key] ?? period.key;
  const lines = [
    `Analytics for ${label} (${date(period.start, period.timeZone)} – ${date(new Date(new Date(period.end).getTime() - 1).toISOString(), period.timeZone)}, ${period.timeZone}); ${
      summary.mode === "published"
        ? "lifetime metrics of posts published in the period"
        : "metrics gained during the period (approximate)"
    }.`,
    `Posts: ${summary.totals.posts}${change(summary.change?.posts)} across ${summary.totals.publications} publications.`,
    `Views: ${number(summary.totals.metrics.views)}${change(summary.change?.views)}. Engagements: ${number(summary.totals.engagements)}${change(
      summary.change?.engagements,
    )}. Engagement rate: ${percent(summary.totals.engagementRate)}.`,
    `All metrics: ${totalsLine(summary.totals)}.`,
  ];
  if (summary.byPlatform.length > 0) {
    lines.push("By platform:");
    for (const platform of summary.byPlatform)
      lines.push(
        `- ${platformLabel(platform.platform)}: ${platform.posts} posts, ${totalsLine(platform)}${
          platform.share === null ? "" : `, ${percent(platform.share)} of engagement`
        }`,
      );
  }
  if (summary.topPosts.length > 0) {
    lines.push("Top posts:");
    summary.topPosts.forEach((post, index) => lines.push(postLine(post, index, period.timeZone)));
  }
  if (summary.followers.length > 0) {
    lines.push(
      `Followers: ${summary.followers
        .map(
          (entry) =>
            `${platformLabel(entry.platform)}${entry.username ? ` @${entry.username.replace(/^@/, "")}` : ""} ${number(entry.current)}${
              entry.change ? ` (${entry.change > 0 ? "+" : ""}${number(entry.change)})` : ""
            }`,
        )
        .join("; ")}.`,
    );
  }
  const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  for (const account of summary.byAccount) {
    const who = `${platformLabel(account.platform)} ${account.username ?? account.displayName ?? account.accountId}`;
    const slot = account.bestTime;
    if (slot)
      lines.push(
        `${who} — best posting time: ${weekdays[slot.weekday]} ${slot.hour}:00 (${period.timeZone}), based on ${slot.posts} posts.`,
      );
    const movement = account.observedFollowers;
    if (movement)
      lines.push(
        `${who} — minimum follower changes between daily counts: +${movement.increases}, −${movement.decreases}. Actual gains and losses may be higher.`,
      );
  }
  if (summary.coverage.pending > 0 || summary.coverage.unavailable > 0)
    lines.push(
      `Coverage: numbers for ${summary.coverage.withData} of ${summary.coverage.publications} publications (${summary.coverage.pending} not read yet, ${summary.coverage.unavailable} unavailable).`,
    );
  for (const notice of summary.notices)
    lines.push(
      `Note (${platformLabel(notice.platform)}${notice.username ? ` @${notice.username}` : ""}): ${notice.message}${
        notice.reconnectRecommended ? " The user can reconnect the account in the SimplePost web app." : ""
      }`,
    );
  return lines.join("\n");
}

function formatAccounts(accounts: AccountAnalyticsOverview[]): string {
  if (accounts.length === 0) return "No connected accounts.";
  return accounts
    .map((account) => {
      const who = `${platformLabel(account.platform)}${account.username ? ` @${account.username.replace(/^@/, "")}` : ""}`;
      const metrics = Object.entries(account.metrics)
        .map(([name, value]) => `${name} ${number(value)}`)
        .join(", ");
      const notes = [
        account.postAnalytics ? null : "post analytics unavailable",
        account.reconnectRecommended ? "reconnect to unlock more analytics" : null,
        account.notice,
      ].filter(Boolean);
      return `- ${who} [${account.accountId}]: ${metrics || "no account metrics yet"}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`;
    })
    .join("\n");
}

/* ------------------------------------------------------------------------ */
/* Handlers                                                                  */
/* ------------------------------------------------------------------------ */

type RefreshMode = z.infer<typeof RefreshSchema>;

async function analyticsScope(context: McpToolAuthContext, id?: string, write = false) {
  await requirePostAnalytics(context.userId);
  const scope = await resolveMcpWorkspace(context, id, write);
  const [allowedPlatforms, granted] = await Promise.all([
    analyticsPlatforms(context.userId, scope.userId),
    analyticsPlatforms(context.userId, scope.userId, true),
  ]);
  return { ...scope, allowedPlatforms, granted, youtubeAvailable: !granted || granted.includes("youtube") };
}

type AnalyticsScope = Awaited<ReturnType<typeof analyticsScope>>;

async function shouldRefresh(context: McpToolAuthContext, scope: AnalyticsScope, refresh: RefreshMode) {
  if (context.readOnly || refresh === "none" || !scope.canManage) return false;
  if (!hasMcpScope(context.scope, "posts:write")) return false;
  return canRefreshAnalytics(scope.userId);
}

function reconnectUrl(scope: AnalyticsScope, account: { accountId: string; reconnectRecommended: boolean }) {
  return scope.canManage && account.reconnectRecommended
    ? mcpReconnectUrl(account.accountId, "/analytics", scope.workspaceId)
    : undefined;
}

export async function getPostAnalyticsTool(
  actorId: string,
  input: z.infer<typeof getPostAnalyticsSchema>,
  access: Omit<McpToolAuthContext, "userId"> = {},
) {
  const context = { ...access, userId: actorId };
  const scope = await analyticsScope(context, input.workspaceId);
  const { userId, workspaceId, allowedPlatforms } = scope;
  const postIds = [...new Set(input.postIds)];
  await ((await shouldRefresh(context, scope, input.refresh))
    ? refreshAnalyticsForUser(userId, {
        workspaceId,
        postIds,
        platforms: allowedPlatforms,
        force: input.refresh === "force",
        budgetMs: 20_000,
        accounts: false,
      })
    : ensureAnalyticsRowsForUser(userId, { workspaceId, postIds, platforms: allowedPlatforms }));
  const views = await Promise.all(
    postIds.map((postId) => getPostAnalyticsView(userId, postId, workspaceId, allowedPlatforms)),
  );
  const posts = views
    .filter((view): view is PostAnalyticsView => view !== null)
    .map((view) => ({
      ...view,
      accounts: view.accounts.map((account) => ({ ...account, reconnectUrl: reconnectUrl(scope, account) })),
    }));
  const youtubePosts =
    posts.length > 0
      ? await prisma.post.findMany({
          where: {
            id: { in: posts.map((post) => post.postId) },
            userId,
            accounts: { some: { userId, workspaceId, platform: "youtube" } },
          },
          select: { id: true },
        })
      : [];
  const youtubePostIds = new Set(youtubePosts.map((post) => post.id));
  const visiblePosts = posts.filter((post) => post.accounts.length > 0 || !youtubePostIds.has(post.postId));
  const youtubeAnalytics =
    youtubePostIds.size > 0 && scope.youtubeAvailable ? youtubeAnalyticsNotice(workspaceId) : undefined;
  const result = {
    kind: "post_analytics" as const,
    posts: visiblePosts,
    notFound: postIds.filter((_, index) => views[index] === null),
    ...(youtubeAnalytics && { youtubeAnalytics }),
  };
  const text = [
    ...(youtubePostIds.size > 0 ? [youtubeAnalyticsMessage(workspaceId, scope.youtubeAvailable)] : []),
    ...visiblePosts.map((post) => formatPostAnalytics(post)),
    ...(result.notFound.length > 0 ? [`Not found: ${result.notFound.join(", ")}.`] : []),
  ].join("\n\n");
  return { result, text };
}

function missingPlatformsMessage(platforms: string[]) {
  const names = new Intl.ListFormat("en", { type: "conjunction" }).format(platforms.map((name) => platformLabel(name)));
  return `Not included: ${names}. SimplePost has no analytics for ${platforms.length === 1 ? "this platform" : "these platforms"} yet, so posts published there are not counted here. This does not mean nothing was published. Use inspect_posts with status posted to list them.`;
}

/** Explains what the numbers leave out: YouTube, and connected platforms without analytics. */
async function analyticsHandoff(
  scope: AnalyticsScope,
  filters: { platforms?: readonly string[]; accountIds?: string[] },
  text: string,
  hasOtherResults: boolean,
) {
  const { platforms, accountIds } = filters;
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      ...(accountIds?.length ? { id: { in: accountIds } } : {}),
    },
    select: { platform: true },
  });
  const requested = platforms?.length ? platforms : accounts.map((account) => account.platform);
  const missing = withoutAnalytics(
    requested.filter((platform) => platform !== "youtube"),
    scope.granted,
  );
  const body = missing.length > 0 ? `${text}\n\n${missingPlatformsMessage(missing)}` : text;
  if (!requested.includes("youtube")) return { text: body };

  const message = youtubeAnalyticsMessage(scope.workspaceId, scope.youtubeAvailable);
  return {
    ...(scope.youtubeAvailable && { youtubeAnalytics: youtubeAnalyticsNotice(scope.workspaceId) }),
    text: hasOtherResults || missing.length > 0 ? `${message}\n\n${body}` : message,
  };
}

function sinceFor(input: {
  period: string;
  from?: string;
  to?: string;
  timeZone?: string;
  mode?: string;
}): Date | undefined {
  // Activity counts gains on older posts too, so their numbers must be refreshed as well.
  if (input.mode === "activity" || (input.period === "all_time" && !input.from)) return undefined;
  return resolvePeriod(input as Parameters<typeof resolvePeriod>[0]).start;
}

export async function getAnalyticsSummaryTool(
  actorId: string,
  input: z.infer<typeof getAnalyticsSummarySchema>,
  access: Omit<McpToolAuthContext, "userId"> = {},
) {
  const context = { ...access, userId: actorId };
  const scope = await analyticsScope(context, input.workspaceId);
  const { userId, workspaceId, allowedPlatforms } = scope;
  const since = sinceFor(input);
  await ((await shouldRefresh(context, scope, input.refresh))
    ? refreshAnalyticsForUser(userId, {
        workspaceId,
        since,
        force: input.refresh === "force",
        budgetMs: 20_000,
        platforms: intersectPlatforms(allowedPlatforms, input.platforms?.length ? input.platforms : undefined),
        accountIds: input.accountIds,
      })
    : ensureAnalyticsRowsForUser(userId, {
        workspaceId,
        since,
        platforms: intersectPlatforms(allowedPlatforms, input.platforms?.length ? input.platforms : undefined),
      }));
  const { accountChoices, ...data } = await getAnalyticsSummary(userId, {
    ...input,
    workspaceId,
    allowedPlatforms,
    includeAccountChoices: true,
  });
  const summary = {
    ...data,
    notices: data.notices.map((notice) => ({ ...notice, reconnectUrl: reconnectUrl(scope, notice) })),
  };
  const { text, ...notice } = await analyticsHandoff(
    scope,
    input,
    formatSummary(summary),
    summary.byAccount.length > 0,
  );
  const support = splitPlatformSupport(scope.granted, analyticsImplemented, "analytics");
  const platformSupport = {
    supported: support.supported.filter((platform) => platform !== "youtube"),
    comingSoon: support.comingSoon.filter((platform) => platform !== "youtube"),
  };
  const { platforms, accountIds } = summary.filters;
  const accountInsights = summary.byAccount.map(({ accountId, bestTime, observedFollowers }) => ({
    accountId,
    bestTime,
    observedFollowers,
  }));
  const byAccount = summary.byAccount.map(({ bestTime: _time, observedFollowers: _movement, ...account }) => account);
  return {
    result: {
      kind: "analytics_summary" as const,
      summary: { ...summary, filters: { platforms, accountIds }, byAccount },
      ...notice,
    },
    text,
    app: { platformSupport, accountChoices, accountInsights },
  };
}

export async function listPostAnalyticsTool(
  actorId: string,
  input: z.infer<typeof listPostAnalyticsSchema>,
  access: Omit<McpToolAuthContext, "userId"> = {},
) {
  const context = { ...access, userId: actorId };
  const scope = await analyticsScope(context, input.workspaceId);
  const { userId, workspaceId, allowedPlatforms } = scope;
  const since = sinceFor(input);
  await ((await shouldRefresh(context, scope, input.refresh))
    ? refreshAnalyticsForUser(userId, {
        workspaceId,
        since,
        force: input.refresh === "force",
        budgetMs: 20_000,
        accounts: false,
        platforms: intersectPlatforms(allowedPlatforms, input.platforms?.length ? input.platforms : undefined),
        accountIds: input.accountIds,
      })
    : ensureAnalyticsRowsForUser(userId, {
        workspaceId,
        since,
        platforms: intersectPlatforms(allowedPlatforms, input.platforms?.length ? input.platforms : undefined),
      }));
  const list = await listPostAnalytics(userId, { ...input, workspaceId, allowedPlatforms });
  const offset = (list.pagination.page - 1) * list.pagination.limit;
  const text =
    list.posts.length === 0
      ? input.metric || input.postType || input.accountIds?.length || input.platforms?.length
        ? "No posts match these filters in this period."
        : "No posts with analytics in this period."
      : [
          `Posts ranked by ${input.sortBy} (${input.order === "desc" ? "highest first" : "lowest first"}), page ${list.pagination.page} of ${list.pagination.totalPages}, ${list.pagination.total} posts:`,
          ...list.posts.map((post, index) => postLine(post, offset + index, list.period.timeZone)),
        ].join("\n");
  const handoff = await analyticsHandoff(scope, input, text, list.posts.length > 0);
  const { text: responseText, ...notice } = handoff;
  return { result: { kind: "post_analytics_list" as const, ...list, ...notice }, text: responseText };
}

export async function getAccountAnalyticsTool(
  actorId: string,
  input: z.infer<typeof getAccountAnalyticsSchema>,
  access: Omit<McpToolAuthContext, "userId"> = {},
) {
  const context = { ...access, userId: actorId };
  const scope = await analyticsScope(context, input.workspaceId);
  const { userId, workspaceId, allowedPlatforms } = scope;
  if (await shouldRefresh(context, scope, input.refresh)) {
    await refreshAccountAnalytics({
      userId,
      workspaceId,
      force: input.refresh === "force",
      reason: "manual",
      platforms: intersectPlatforms(allowedPlatforms, input.platforms?.length ? input.platforms : undefined),
    });
  }
  const data = await getAccountsAnalytics(
    userId,
    workspaceId,
    intersectPlatforms(allowedPlatforms, input.platforms?.length ? input.platforms : undefined),
  );
  const accounts = data.map((account) => ({
    ...account,
    reconnectUrl: reconnectUrl(scope, account),
  }));
  const { text, ...notice } = await analyticsHandoff(scope, input, formatAccounts(accounts), accounts.length > 0);
  return { result: { kind: "account_analytics" as const, accounts, ...notice }, text };
}

export async function refreshAnalyticsTool(context: McpToolAuthContext, input: z.infer<typeof refreshAnalyticsSchema>) {
  const scope = await analyticsScope(context, input.workspaceId, true);
  const { userId, workspaceId, allowedPlatforms } = scope;
  if (!(await canRefreshAnalytics(userId))) {
    throw new ForbiddenError(serverMessage("Analytics refresh requires an active plan or trial."));
  }
  const result = await refreshAnalyticsForUser(userId, {
    workspaceId,
    budgetMs: 20_000,
    since: input.postIds ? undefined : sinceFor({ ...input, period: input.period ?? "last_90d" }),
    postIds: input.postIds,
    accountIds: input.accountIds,
    force: input.force,
    platforms: intersectPlatforms(allowedPlatforms, input.platforms?.length ? input.platforms : undefined),
  });
  const { text, ...notice } = await analyticsHandoff(
    scope,
    input,
    JSON.stringify(result),
    result.posts.refreshed > 0 || result.accounts > 0,
  );
  return { result: { ...result, ...notice }, text };
}

export const refreshAnalyticsOutputSchema = AnalyticsRefreshResponseSchema.extend({
  youtubeAnalytics: youtubeAnalyticsNoticeSchema.optional(),
});
