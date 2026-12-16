import { createHash } from "node:crypto";

import { prisma } from "@/lib/prisma";
import type { AccountResultsMap, AccountOverridesMap, ThreadSegment, ThreadSegmentResult } from "@/types";

export type Counts = { published: number; scheduled: number };
export type UsageEntry = { id: string; status: keyof Counts; message: string; date: string; platforms: string[] };

const hash = (url: string) => createHash("sha256").update(url).digest("hex");
export async function recordSource(userId: string, url: string, assetId: string) {
  await prisma.mediaSource.createMany({ data: [{ userId, urlHash: hash(url), assetId }], skipDuplicates: true });
}

export async function recordFittedSource(userId: string, original: string, fitted: string) {
  const source = await prisma.mediaSource.findFirst({
    where: { userId, urlHash: hash(original), user: { features: { some: { feature: "MEDIA" } } } },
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
  accounts: { select: { id: true, platform: true } },
  media: { select: { url: true } },
  accountResults: true,
  threadResults: true,
  accountOverrides: true,
  thread: true,
} as const;

// Reconstruct the segments sent to each account just as the publisher does.
// An attachment, a draft and an unsuccessful delivery are not uses.
export async function mediaUsage(userId: string, assetId?: string) {
  const links = await prisma.mediaSource.findMany({
    where: { userId, assetId },
    select: { urlHash: true, assetId: true },
  });
  const sources = new Map(links.map((link) => [link.urlHash, link.assetId]));
  const counts: Record<string, Counts> = Object.create(null);
  const history: UsageEntry[] = [];
  let cursor: string | undefined;
  while (sources.size > 0) {
    const posts = await prisma.post.findMany({
      where: {
        userId,
        workspaceReviewId: null,
        status: { in: ["scheduled", "pending", "published", "failed"] },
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
      const uses = new Map<string, UsageEntry>();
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
          if (!success && !queued) continue;
          for (const file of segment.media ?? []) {
            if (!file?.url) continue;
            const source = sources.get(hash(file.url));
            if (!source) continue;
            const existing = uses.get(source);
            if (existing?.status === "published" && !success) continue;
            const status = success ? "published" : "scheduled";
            const entry: UsageEntry =
              existing?.status === status
                ? existing
                : {
                    id: post.id,
                    status,
                    message: (override?.message ?? post.message).slice(0, 200),
                    date: success
                      ? (post.publishedAt?.toISOString() ?? outcome?.completedAt ?? post.updatedAt.toISOString())
                      : (post.scheduledFor ?? post.updatedAt).toISOString(),
                    platforms: [],
                  };
            if (platform && !entry.platforms.includes(platform)) entry.platforms.push(platform);
            uses.set(source, entry);
          }
        }
      }
      for (const [source, entry] of uses) {
        const count = (counts[source] ??= { published: 0, scheduled: 0 });
        count[entry.status]++;
        if (assetId) history.push(entry);
      }
    }
    if (posts.length < 200) break;
    cursor = posts.at(-1)!.id;
  }
  return { counts, history: history.sort((a, b) => Date.parse(b.date) - Date.parse(a.date)) };
}
