import { createHash } from "node:crypto";

import { usersWithFeature, hasFeature } from "@/lib/features";
import { prisma } from "@/lib/prisma";
import type { AccountResultsMap, AccountOverridesMap, ThreadSegment, ThreadSegmentResult } from "@/types";

export type Counts = { published: number; scheduled: number };
export type UsageEntry = {
  workspaceId?: string;
  id: string;
  status: keyof Counts;
  message: string;
  date: string;
  platforms: string[];
};

const hash = (url: string) => createHash("sha256").update(url).digest("hex");
export async function recordSource(userId: string, url: string, assetId: string) {
  await prisma.mediaSource.createMany({ data: [{ userId, urlHash: hash(url), assetId }], skipDuplicates: true });
}

export async function recordFittedSource(userId: string, original: string, fitted: string) {
  const source = await prisma.mediaSource.findFirst({
    where: { userId, urlHash: hash(original), user: usersWithFeature("MEDIA") },
    select: { assetId: true },
  });
  if (source) await recordSource(userId, fitted, source.assetId);
}

const fields = {
  id: true,
  status: true,
  message: true,
  publishedAt: true,
  scheduledFor: true,
  updatedAt: true,
  accountSchedules: { select: { accountId: true, scheduledFor: true } },
  accounts: { select: { id: true, platform: true } },
  media: { select: { url: true } },
  workspaceReview: { select: { postId: true, post: { select: { workspaceId: true } } } },
  accountResults: true,
  threadResults: true,
  accountOverrides: true,
  thread: true,
} as const;

// Reconstruct the segments sent to each account just as the publisher does.
// An attachment and an unsuccessful delivery are not uses. Saved drafts are
// reported separately so published and scheduled counts stay delivery-based.
export async function mediaUsage(userId: string, assetId?: string, workspaceId?: string | null) {
  const links = workspaceId
    ? []
    : await prisma.mediaSource.findMany({
        where: { userId, ...(assetId ? { OR: [{ assetId }, { additionalAssetIds: { has: assetId } }] } : {}) },
        select: { urlHash: true, assetId: true, additionalAssetIds: true },
      });
  const sources = new Map(
    links.map((link) => [link.urlHash, assetId ? [assetId] : [link.assetId, ...(link.additionalAssetIds ?? [])]]),
  );
  // Team release re-uploads files to the workspace owner. Only match the
  // original file IDs still present in an actual delivery for a current member.
  const team = new Map<string, Map<string, string[]>>();
  if (await hasFeature(userId, "TEAM_WORKSPACES")) {
    const outputs = await prisma.mediaSeriesOutput.findMany({
      where: {
        series: workspaceId
          ? { workspaceId }
          : {
              userId,
              workspaceId: { not: null },
            },
        ...(assetId ? { assetIds: { has: assetId } } : {}),
      },
      select: { postId: true, assetIds: true, fileIds: true, series: { select: { config: true } } },
    });
    for (const out of outputs) {
      // Older team deliveries sourced photos from Personal. Keep that usage with those originals.
      if (
        workspaceId !== undefined &&
        Boolean((out.series.config as { scoped?: boolean }).scoped) !== Boolean(workspaceId)
      )
        continue;
      const files = new Map<string, string[]>();
      out.fileIds.forEach((id, index) => {
        const ids = out.fileIds.length === 1 ? out.assetIds : [out.assetIds[index]];
        files.set(
          id,
          ids.filter((source) => !assetId || source === assetId),
        );
      });
      team.set(out.postId, files);
    }
  }
  const personal = { ...(workspaceId ? { id: { in: [] } } : {}), userId, workspaceReviewId: null };
  const scope =
    team.size > 0
      ? {
          OR: [
            personal,
            {
              workspaceReview: { post: { id: { in: [...team.keys()] }, workspace: { members: { some: { userId } } } } },
            },
          ],
        }
      : personal;
  const counts: Record<string, Counts> = Object.create(null);
  const drafts: Record<string, number> = Object.create(null);
  const history: UsageEntry[] = [];
  let cursor: string | undefined;
  while (sources.size > 0 || team.size > 0) {
    const posts = await prisma.post.findMany({
      where: {
        ...scope,
        status: { in: ["draft", "scheduled", "pending", "published", "failed"] },
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      select: fields,
      orderBy: { id: "asc" },
      take: 200,
    });
    for (const post of posts) {
      const outcomes = post.accountResults as AccountResultsMap | null;
      const threads = post.threadResults as Record<string, ThreadSegmentResult[]> | null;
      const overrides = post.accountOverrides as AccountOverridesMap | null;
      const queued = post.status === "scheduled" || post.status === "pending";
      const accounts = new Map(post.accounts.map((a) => [a.id, a.platform as string]));
      // A disconnected account can still have successful past deliveries.
      for (const result of Object.values(outcomes ?? {})) accounts.set(result.accountId, result.platform);
      if (accounts.size === 0) accounts.set("", "");
      if (post.status === "draft") {
        const used = new Set<string>();
        for (const id of accounts.keys()) {
          const override = overrides?.[id];
          const segments = [
            { media: override?.media ?? post.media },
            ...(override?.thread ?? (post.thread as ThreadSegment[] | null) ?? []),
          ];
          for (const file of segments.flatMap((segment) => segment.media ?? []))
            if (file?.url) for (const source of sources.get(hash(file.url)) ?? []) used.add(source);
        }
        for (const source of used) drafts[source] = (drafts[source] ?? 0) + 1;
        continue;
      }
      // Count a post once per state, but keep distinct delivery times in its history.
      const schedule = new Map(post.accountSchedules?.map((row) => [row.accountId, row.scheduledFor]));
      const uses = new Map<string, Map<string, UsageEntry>>();
      for (const [id, platform] of accounts) {
        const outcome = outcomes?.[id];
        const override = overrides?.[id];
        const segments = [
          { media: override?.media ?? post.media },
          ...(override?.thread ?? (post.thread as ThreadSegment[] | null) ?? []),
        ];
        const results = threads?.[id];
        for (const [index, segment] of segments.entries()) {
          const success = results?.length
            ? results.some((r) => r.index === index && r.success)
            : (outcome?.success ?? post.status === "published") || !!outcome?.placementResults?.some((r) => r.success);
          // A recorded attempt is no longer waiting for the dispatcher.
          if (!success && (!queued || outcome)) continue;
          const status = success ? "published" : "scheduled";
          const date = success
            ? (outcome?.completedAt ?? post.publishedAt?.toISOString() ?? post.updatedAt.toISOString())
            : (schedule.get(id) ?? post.scheduledFor ?? post.updatedAt).toISOString();
          const key = assetId ? status + ":" + date : status;
          for (const file of segment.media ?? []) {
            if (!file?.url) continue;
            const matches = post.workspaceReview
              ? team.get(post.workspaceReview.postId)?.get("id" in file ? String(file.id) : "")
              : sources.get(hash(file.url));
            for (const source of matches ?? []) {
              const entries = uses.get(source) ?? new Map<string, UsageEntry>();
              const entry: UsageEntry = entries.get(key) ?? {
                id: post.workspaceReview?.postId ?? post.id,
                workspaceId: post.workspaceReview?.post.workspaceId,
                status,
                message: (override?.message ?? post.message).slice(0, 200),
                date,
                platforms: [],
              };
              if (platform && !entry.platforms.includes(platform)) entry.platforms.push(platform);
              entries.set(key, entry);
              uses.set(source, entries);
            }
          }
        }
      }
      for (const [source, entries] of uses) {
        const count = (counts[source] ??= { published: 0, scheduled: 0 });
        const states = new Set<keyof Counts>();
        for (const entry of entries.values()) {
          states.add(entry.status);
          if (assetId) history.push(entry);
        }
        for (const status of states) count[status]++;
      }
    }
    if (posts.length < 200) break;
    cursor = posts.at(-1)!.id;
  }
  return { counts, drafts, history: history.sort((a, b) => Date.parse(b.date) - Date.parse(a.date)) };
}
