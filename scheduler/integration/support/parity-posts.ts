/**
 * Fixtures for the web ↔ MCP post parity suites (parity-posts, parity-editor).
 * Load after the module mocks from `mocks.ts`.
 */
import { CATEGORY_COLORS } from "@/lib/categories/constants";
import { normalizeLinkUtm } from "@/lib/link-utm/schema";
import { prisma } from "@/lib/prisma";

import { connectAccount, createUser, mcp, mintMcpToken, web } from "./harness";

import type { Feature } from "@prisma/client";

/** Storage base for media that counts as already uploaded, so nothing is downloaded. */
export const OWNED_MEDIA_BASE = "https://media.example.invalid";

export function ownedMedia(userId: string, type: "image" | "video" | "document", filename: string) {
  return {
    id: `${userId}-${filename}`,
    type,
    url: `${OWNED_MEDIA_BASE}/uploads/${userId}/${filename}`,
    filename,
    size: 2048,
    contentType: { image: "image/jpeg", video: "video/mp4", document: "application/pdf" }[type],
  };
}

/** A user with one account per platform (`<id>-<platform>`), a Personal category and an MCP token. */
export async function setupParityUser(id: string, platforms: string[], features: Feature[] = ["BIGBANG"]) {
  await createUser(id, { features });
  const accounts: Record<string, string> = {};
  for (const platform of platforms) {
    accounts[platform] = `${id}-${platform}`;
    await connectAccount(id, accounts[platform], platform);
  }
  const category = await prisma.postCategory.create({
    data: { id: `${id}-category`, userId: id, name: "Launch", color: CATEGORY_COLORS[0] },
  });
  return { id, accounts, categoryId: category.id, web: web(id), mcp: mcp(await mintMcpToken(id)) };
}

/** The post as `GET /api/v1/posts/[id]` serializes it. */
export interface WebPost {
  id: string;
  message: string;
  status: string;
  accountIds: string[];
  scheduledFor: string | null;
  updatedAt: string;
  media: unknown[];
  thread?: { message: string }[];
  accountOptions?: Record<string, Record<string, unknown>>;
  accountOverrides?: Record<string, unknown>;
  categoryId?: string | null;
  accountSchedules?: { accountId: string; scheduledFor: string }[];
  repeatRule?: Record<string, unknown>;
  repostEnabled: boolean;
  repostDelayHours: number;
  firstCommentEnabled: boolean;
  firstCommentText: string | null;
  firstCommentDelayMinutes: number;
  utm?: Record<string, string>;
}

export async function getWebPost(client: ReturnType<typeof web>, id: string) {
  const { post } = await client.get<{ post: WebPost }>(`/api/v1/posts/${id}`);
  return post;
}

/**
 * The PATCH body the web edit form (components/post-form.tsx, EditPostForm)
 * sends for a BIGBANG user who loaded `post` and changed only the given
 * fields. The version belongs to the draft as originally loaded.
 */
export function webFormEditBody(post: WebPost, edits: { message?: string } = {}) {
  const schedule = post.status !== "draft";
  const times = new Set((post.accountSchedules ?? []).map((row) => row.scheduledFor));
  const body: Record<string, unknown> = {
    expectedUpdatedAt: post.updatedAt,
    message: (edits.message ?? post.message).trim(),
    accountIds: post.accountIds,
    postingMode: schedule ? "schedule" : "draft",
    media: post.media,
  };
  if (schedule) {
    if (times.size > 1)
      body.accountSchedules = post.accountSchedules!.map(({ accountId, scheduledFor }) => ({
        accountId,
        scheduledFor,
      }));
    else body.scheduledFor = post.scheduledFor;
    // repeatPlan() resends a stored rule unchanged and sends null otherwise.
    body.repeatRule = post.repeatRule ?? null;
  }
  body.categoryId = post.categoryId ?? null;
  const options = Object.fromEntries(
    post.accountIds.flatMap((accountId) =>
      post.accountOptions?.[accountId] ? [[accountId, post.accountOptions[accountId]]] : [],
    ),
  );
  if (Object.keys(options).length > 0) body.accountOptions = options;
  if (post.accountOverrides && Object.keys(post.accountOverrides).length > 0)
    body.accountOverrides = post.accountOverrides;
  if (post.thread?.length) body.thread = post.thread;
  body.firstComment = {
    enabled: post.firstCommentEnabled,
    text: (post.firstCommentText ?? "").trim(),
    delayMinutes: post.firstCommentDelayMinutes,
  };
  body.utm = normalizeLinkUtm(post.utm);
  return body;
}

/** The stored post with relations, minus identity and timestamps, for comparing two create paths. */
export async function storedPostShape(id: string) {
  const post = await prisma.post.findUniqueOrThrow({
    where: { id },
    include: { accounts: { select: { id: true } }, accountSchedules: true, media: true },
  });
  const {
    id: _id,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    idempotencyKey: _idempotencyKey,
    accounts,
    accountSchedules,
    media,
    ...fields
  } = post;
  return {
    ...fields,
    // A missing thread is stored as null or [] depending on the writer.
    thread: fields.thread ?? [],
    accountIds: accounts.map((account) => account.id).sort(),
    accountSchedules: accountSchedules
      .map((row) => ({ accountId: row.accountId, scheduledFor: row.scheduledFor.toISOString() }))
      .sort((a, b) => a.accountId.localeCompare(b.accountId)),
    media: media.map((item) => ({ type: item.type, url: item.url, filename: item.filename })),
  };
}

export type ScheduleEntry = {
  postId: string | null;
  at: string;
  localTime: string;
  platforms: string[];
  status: string;
};

/** Flattens get_schedule days into post entries for one post. */
export function scheduleEntries(schedule: { days: { entries: ScheduleEntry[] }[] }, postId: string) {
  return schedule.days.flatMap((day) => day.entries).filter((entry) => entry.postId === postId);
}
