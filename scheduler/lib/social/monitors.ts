import { createHash } from "node:crypto";

import { Feature, Prisma } from "@prisma/client";
import {
  replyToSocialComment,
  searchSocialPosts as discover,
  socialSearchQuery,
  DiscoveryError,
  lookupThreads,
  threadsLookupTarget,
  THREADS_DEFAULT_PAGES,
  THREADS_MAX_PAGES,
  ThreadsProviderError,
} from "@simple-post/sdk";
import { z } from "zod";

import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { recordFunnelEvent } from "@/lib/analytics/events";
import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { engagementAccountWhere, requireEngagement } from "@/lib/engagement";
import { platformGrantWhere, scopedFeaturePlatforms } from "@/lib/feature-platforms";
import { usersWithFeature, requireSocialInbox } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";
import type { ConnectedAccount } from "@/types";

import { definitelyFailed, refreshedAccount, socialAccount } from "./activity";
import { hasInboxScopes } from "./permissions";
import { cachedThreadsPost } from "./threads-cache";

const SCHEDULED_PLATFORMS = ["instagram", "threads", "bluesky", "youtube", "forem"];
/** Searches on X are billed, so they only run when a person confirms them. */
export const SEARCH_PLATFORMS = [...SCHEDULED_PLATFORMS, "x", "twitter"];

function queryFor(platform: string, query: string) {
  try {
    return socialSearchQuery(platform, query);
  } catch {
    throw new BadRequestError("Use a single hashtag or a valid search term.");
  }
}

export const monitorCommand = z.object({
  action: z.enum(["list", "search", "save", "pause", "resume", "delete", "dismiss", "seen", "reply"]),
  accountId: z.string().min(1).max(128).optional(),
  id: z.string().min(1).max(128).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  query: z.string().trim().min(1).max(120).optional(),
  intervalMinutes: z.number().int().min(30).max(1440).optional(),
  top: z.boolean().optional(),
  paid: z.boolean().optional(),
  body: z.string().trim().min(1).max(5000).optional(),
});
type Scope = { userId: string; workspaceId: string | null; actorId: string; external?: boolean; background?: boolean };
type Input = z.infer<typeof monitorCommand>;
const missing = () => new NotFoundError("Monitor or account unavailable.");
const day = 86_400_000;
function paid(platform: string) {
  return ["x", "twitter"].includes(platform);
}
async function allowedAccounts({ userId, workspaceId, actorId, external }: Scope) {
  const engaged = await requireEngagement(userId, actorId);
  const grants = engaged.filter((platform) => SEARCH_PLATFORMS.includes(platform));
  await requireSocialInbox(userId);
  if (userId !== actorId) await requireSocialInbox(actorId);
  const platforms = await scopedFeaturePlatforms("SOCIAL_INBOX", actorId, userId);
  return prisma.connectedAccount.findMany({
    where: {
      userId,
      workspaceId,
      platform: { in: grants.filter((p) => (!platforms || platforms.includes(p)) && (!external || p !== "youtube")) },
    },
    select: { id: true, username: true, platform: true, displayName: true, scope: true },
  });
}
export const threadsLookupSchema = z.object({
  accountId: z.string().min(1).max(128),
  action: z.enum(["profile", "posts", "resolve"]),
  username: z.string().trim().max(31).optional(),
  permalink: z.string().trim().max(2048).optional(),
  after: z.string().min(1).max(2048).optional(),
  maxPages: z
    .number()
    .int()
    .min(1)
    .max(THREADS_MAX_PAGES)
    .optional()
    .describe("Pages to check when resolving a link. Defaults to 10 pages of 50 posts, up to 20 pages."),
});

type LookupInput = z.infer<typeof threadsLookupSchema>;

async function resolveThreads(scope: Scope, input: LookupInput) {
  const target = threadsLookupTarget(input);
  if (input.action === "resolve") {
    const cached = await cachedThreadsPost(scope.userId, scope.workspaceId, input.accountId, target);
    if (cached) return cached;
  }
  const account = await refreshedAccount(scope.userId, input.accountId, scope.workspaceId);
  if (account.platform !== "threads") throw missing();
  if (!account.scope?.split(/[\s,]+/u).includes("threads_profile_discovery")) {
    if (input.action === "resolve")
      return {
        found: false as const,
        reason: "missing_permission",
        requiredScope: "threads_profile_discovery",
        after: null,
        requests: 0,
        postsChecked: 0,
      };
    throw new BadRequestError("Reconnect Threads and approve profile discovery.");
  }
  return lookupThreads(account.accessToken, input);
}

export async function readThreads(scope: Scope, input: LookupInput, channel: "api" | "mcp" = "api") {
  const accounts = await allowedAccounts(scope);
  if (!accounts.some((a) => a.id === input.accountId && a.platform === "threads")) throw missing();
  await assertActiveSubscription(scope.userId, { action: "threads_lookup" });
  const start = Date.now();
  const metrics = {
    method: input.action,
    maxPages: input.action === "resolve" ? (input.maxPages ?? THREADS_DEFAULT_PAGES) : 1,
  };
  const measure = (properties: Record<string, unknown>) =>
    recordFunnelEvent(scope.actorId, "threads_lookup", {
      channel,
      internalAccounts: "flag",
      properties: { ...metrics, ...properties, durationMs: Date.now() - start },
    });
  try {
    const result = await resolveThreads(scope, input);
    await measure({
      outcome: "found" in result && result.found === false ? "unresolved" : "succeeded",
      source: "source" in result ? result.source : result.requests ? "api" : "none",
      reason: "reason" in result ? result.reason : undefined,
      requests: result.requests,
      postsChecked: result.postsChecked,
    });
    return result;
  } catch (error) {
    const reason =
      error instanceof ThreadsProviderError
        ? error.reason
        : error instanceof DiscoveryError
          ? "invalid_input"
          : "account_error";
    await measure({ outcome: "failed", reason, requests: error instanceof ThreadsProviderError ? 1 : 0 });
    if (error instanceof DiscoveryError) throw new BadRequestError(error.message);
    throw error;
  }
}

async function reserve(account: ConnectedAccount, q: string) {
  const ig = account.platform === "instagram";
  const bucket = createHash("sha256")
    .update((paid(account.platform) ? "x" : account.platform) + ":" + account.platformAccountId)
    .digest("hex");
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${bucket}))`;
    const slot = bucket + ":refresh";
    const current = await tx.socialSearchWindow.findUnique({ where: { key: slot } });
    if (current && current.expiresAt > now) throw new ConflictError("Please wait before refreshing this account.");
    const expiresAt = new Date(now.getTime() + (paid(account.platform) ? 60_000 : 5000));
    await tx.socialSearchWindow.upsert({
      where: { key: slot },
      create: { key: slot, bucket: slot, expiresAt },
      update: { expiresAt },
    });
    if (!ig) return;
    const key = bucket + ":" + createHash("sha256").update(q).digest("hex");
    const previous = await tx.socialSearchWindow.findUnique({ where: { key } });
    if (previous && previous.expiresAt > now) return;
    const count = await tx.socialSearchWindow.count({ where: { bucket, expiresAt: { gt: now } } });
    if (count >= 30) throw new ConflictError("This Instagram profile reached 30 hashtags in seven days.");
    const expiry = new Date(now.getTime() + 7 * day);
    await tx.socialSearchWindow.upsert({
      where: { key },
      create: { key, bucket, expiresAt: expiry },
      update: { expiresAt: expiry },
    });
  });
}
async function search(scope: Scope, account: ConnectedAccount, input: Input) {
  if (!input.query) throw new BadRequestError("Enter a keyword or hashtag.");
  if (paid(account.platform) && (!input.paid || scope.background))
    throw new BadRequestError("X searches require explicit paid confirmation.");
  const q = queryFor(account.platform, input.query);
  if (account.platform === "instagram" && !usesInstagramFacebookLogin(account.tokenMetadata))
    throw new BadRequestError("Connect Instagram through a Facebook Page for hashtag search.");
  await reserve(account, q);
  const matches = await discover(account, q, input.top).catch((error) => {
    if (error instanceof DiscoveryError) throw new BadRequestError(error.message);
    throw new BadRequestError("Could not read search results.");
  });
  const results = [];
  for (const m of matches.slice(0, 20)) {
    if (!m.nativeId || !m.url.startsWith("https://") || !Number.isFinite(Date.parse(m.publishedAt))) continue;
    const fields = {
      lastSeenAt: new Date(),
      url: m.url,
      body: m.body.slice(0, 10_000),
      publishedAt: new Date(m.publishedAt),
      author: m.author,
      target: m.target,
    };
    const key = { accountId: account.id, nativeId: m.nativeId };
    const row = await prisma.socialDiscovery.upsert({
      where: { accountId_nativeId: key },
      create: { ...key, ...fields, queries: [q] },
      update: fields,
    });
    await prisma.socialDiscovery.updateMany({
      where: { id: row.id, NOT: { queries: { has: q } } },
      data: { queries: { push: q } },
    });
    if (!row.dismissed)
      results.push({
        id: row.id,
        postId: m.nativeId,
        permalink: m.url,
        text: fields.body,
        author: m.author,
        timestamp: m.publishedAt,
      });
  }
  if (account.platform === "threads" && results.length === 0) {
    return {
      results,
      searchInfo: {
        reason: matches.length > 0 ? "filtered_locally" : "empty_provider_response",
        searchType: input.top ? "TOP" : "RECENT",
        publicSearchRequiresAppApproval: true,
        beforeApproval: "own_posts_only",
        documentation: "https://developers.facebook.com/docs/threads/keyword-search",
      },
    };
  }
  return { results };
}
async function respond(account: ConnectedAccount, id: string, body: string) {
  const row = await prisma.socialDiscovery.findFirst({ where: { id, accountId: account.id, dismissed: false } });
  if (!row || !["threads", "bluesky", "youtube"].includes(account.platform)) throw missing();
  const limit = account.platform === "threads" ? 500 : account.platform === "bluesky" ? 300 : 5000;
  if (!body.trim() || body.length > limit)
    throw new BadRequestError(serverMessage("Use at most {{count, number}} characters.", { count: limit }));
  const claim = await prisma.socialDiscovery.updateMany({
    where: { id, accountId: account.id, dismissed: false, replyStatus: null },
    data: { replyStatus: "pending", replyBody: body },
  });
  if (!claim.count) throw new ConflictError("A reply has already been attempted. Check the original post.");
  let rejected = false;
  let sent = false;
  try {
    if (account.platform === "youtube") {
      const res = await fetch("https://www.googleapis.com/youtube/v3/commentThreads?part=snippet", {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        headers: { Authorization: "Bearer " + account.accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          snippet: { videoId: row.nativeId, topLevelComment: { snippet: { textOriginal: body } } },
        }),
        signal: AbortSignal.timeout(12_000),
      });
      sent = res.ok;
      rejected = [400, 401, 403, 404, 422, 429].includes(res.status);
    } else {
      const result = await replyToSocialComment({
        account: socialAccount(account),
        target: {
          nativeId: row.nativeId,
          nativePostId: row.nativeId,
          canReply: true,
          body: row.body,
          replyTarget: row.target as Record<string, string> | undefined,
        },
        text: body,
      });
      sent = result.ok;
      rejected = !result.ok && definitelyFailed(result.error);
    }
  } catch {
    throw new ConflictError("Reply unconfirmed. Check the original post before retrying.");
  } finally {
    await prisma.socialDiscovery.updateMany({
      where: { id, replyStatus: "pending" },
      data: rejected
        ? { replyStatus: null, replyBody: null }
        : { replyStatus: sent ? "sent" : "unconfirmed", seen: true },
    });
  }
  if (rejected) throw new BadRequestError("Reply rejected. Check permissions and the reply text.");
  if (!sent) throw new ConflictError("Reply unconfirmed. Check the original post before retrying.");
  return { sent };
}
export async function monitors(scope: Scope, input: Input) {
  const accounts = await allowedAccounts(scope);
  if (input.action === "list") {
    const accountId = { in: accounts.map((a) => a.id) };
    const monitors = await prisma.socialMonitor.findMany({ where: { accountId }, orderBy: { name: "asc" } });
    const items = await prisma.socialDiscovery.findMany({
      where: { accountId, dismissed: false },
      orderBy: { publishedAt: "desc" },
      take: 100,
      select: {
        id: true,
        nativeId: true,
        accountId: true,
        queries: true,
        body: true,
        url: true,
        publishedAt: true,
        author: true,
        seen: true,
        replyStatus: true,
        replyBody: true,
      },
    });
    return {
      accounts: accounts.map(({ scope: granted, ...account }) => ({
        ...account,
        ...(!scope.external &&
          account.platform === "instagram" &&
          hasInboxScopes(granted, ["instagram_manage_insights", "instagram_basic", "pages_read_engagement"]) && {
            canLookupInstagramProfile: true,
          }),
      })),
      monitors,
      items,
    };
  }
  const selected = accounts.find((a) => a.id === input.accountId);
  if (!selected) throw missing();
  const { id: accountId, platform } = selected;
  const { userId, workspaceId } = scope;
  if (input.action === "save") {
    if (!input.query) throw new BadRequestError("Enter a query.");
    if (paid(platform)) throw new BadRequestError("X is manual only.");
    const query = queryFor(platform, input.query);
    const data = {
      query,
      name: input.name ?? query,
      top: input.top ?? false,
      intervalMinutes: Math.max(platform === "youtube" ? 360 : 30, input.intervalMinutes ?? 60),
    };
    const key = { accountId_query: { accountId, query } };
    try {
      if (input.id) {
        const result = await prisma.socialMonitor.updateMany({
          where: { id: input.id, accountId },
          data: { ...data, nextCheckAt: new Date() },
        });
        if (!result.count) throw missing();
        return result;
      }
      return await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${"monitor:" + accountId}))`;
        if (
          !(await tx.socialMonitor.findUnique({ where: key })) &&
          (await tx.socialMonitor.count({ where: { accountId } })) >= 10
        )
          throw new BadRequestError("Limit of ten monitors per account.");
        return tx.socialMonitor.upsert({ where: key, create: { accountId, ...data }, update: data });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
        throw new ConflictError("A monitor for this search already exists.");
      throw error;
    }
  }
  if (input.action === "search" || input.action === "reply") {
    await assertActiveSubscription(userId, { action: "social_monitor_" + input.action });
    const account = await refreshedAccount(userId, accountId, workspaceId, scope.background ? "background" : "manual");
    if (account.platform !== platform) throw missing();
    if (input.action === "search") return search(scope, account, input);
    if (!input.id || !input.body) throw new BadRequestError("Choose a post and write a reply.");
    return respond(account, input.id, input.body);
  }
  if (!input.id) throw missing();
  const where = { id: input.id, accountId };
  if (input.action === "delete") return prisma.socialMonitor.deleteMany({ where });
  if (input.action === "pause" || input.action === "resume")
    return prisma.socialMonitor.updateMany({ where, data: { paused: input.action === "pause" } });
  return prisma.socialDiscovery.updateMany({
    where,
    data: { seen: true, ...(input.action === "dismiss" && { dismissed: true }) },
  });
}
export async function refreshMonitors() {
  const now = new Date();
  await prisma.socialSearchWindow.deleteMany({ where: { expiresAt: { lt: now } } });
  await prisma.socialDiscovery.deleteMany({
    where: { replyStatus: null, dismissed: false, lastSeenAt: { lt: new Date(now.getTime() - 29 * day) } },
  });
  const due = await prisma.socialMonitor.findMany({
    where: {
      paused: false,
      nextCheckAt: { lte: now },
      account: {
        credentialRefreshBlockedAt: null,
        user: usersWithFeature(Feature.SOCIAL_INBOX),
        AND: [
          { OR: platformGrantWhere("SOCIAL_INBOX") },
          { OR: [{ workspaceId: null }, { user: usersWithFeature(Feature.TEAM_WORKSPACES) }] },
          { platform: { in: SCHEDULED_PLATFORMS }, ...engagementAccountWhere() },
        ],
      },
    },
    take: 40,
    orderBy: { nextCheckAt: "asc" },
    include: { account: { select: { userId: true, workspaceId: true, platform: true, platformAccountId: true } } },
  });
  // Leave other queries for this profile due until the next dispatch.
  const profiles = new Set<string>();
  for (const m of due) {
    if (profiles.size >= 4) break;
    const profile = m.account.platform + ":" + m.account.platformAccountId;
    if (profiles.has(profile)) continue;
    profiles.add(profile);
    const where = { id: m.id, paused: false, nextCheckAt: m.nextCheckAt };
    const claim = await prisma.socialMonitor.updateMany({
      where,
      data: { nextCheckAt: new Date(Date.now() + m.intervalMinutes * 60_000) },
    });
    if (!claim.count) continue;
    const { userId, workspaceId } = m.account;
    try {
      await monitors(
        { userId, workspaceId, actorId: userId, background: true },
        { action: "search", accountId: m.accountId, query: m.query, top: m.top },
      );
      await prisma.socialMonitor.updateMany({
        where: { id: m.id },
        data: { lastCheckedAt: new Date(), lastError: null },
      });
    } catch {
      await prisma.socialMonitor.updateMany({
        where: { id: m.id },
        data: { lastError: "Check access, search limits and connection." },
      });
    }
  }
}
