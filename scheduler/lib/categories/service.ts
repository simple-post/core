import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import {
  resolveAccountsWorkspace,
  resolveSchedulingWorkspace,
  schedulingWorkspaceWhere,
  type SchedulingWorkspace,
} from "@/lib/scheduling/workspace-scope";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";

import {
  createCategorySchema,
  MAX_CATEGORIES_PER_SCOPE,
  updateCategorySchema,
  type CategoryColor,
  type PostCategorySummary,
  type PostCategoryWithCounts,
} from "./constants";

const categorySelect = {
  id: true,
  name: true,
  color: true,
  position: true,
  paused: true,
  shuffle: true,
} as const;

function toSummary(category: {
  id: string;
  name: string;
  color: string;
  position: number;
  paused: boolean;
  shuffle: boolean;
}): PostCategorySummary {
  return {
    id: category.id,
    name: category.name,
    color: category.color as CategoryColor,
    position: category.position,
    paused: category.paused,
    shuffle: category.shuffle,
  };
}

function normalizedName(name: string): string {
  return name.trim().toLowerCase();
}

/** Categories of a workspace in display order. Read access: any workspace member (Personal: the user). */
export async function listCategories(
  actorId: string,
  workspaceId?: string | null,
  options: { includePostCounts?: boolean } = {},
): Promise<PostCategoryWithCounts[]> {
  const workspace = await resolveSchedulingWorkspace(actorId, workspaceId, "read");
  const categories = await prisma.postCategory.findMany({
    where: schedulingWorkspaceWhere(workspace),
    select: categorySelect,
    orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const summaries = categories.map((category) => toSummary(category));
  if (!options.includePostCounts || summaries.length === 0) return summaries;

  const grouped = await prisma.post.groupBy({
    by: ["categoryId", "status"],
    where: {
      categoryId: { in: summaries.map((category) => category.id) },
      ...(workspaceId ? {} : { workspaceReviewId: null }),
    },
    _count: { _all: true },
  });
  return summaries.map((category) => {
    const postCounts = { drafts: 0, scheduled: 0, past: 0, failed: 0 };
    for (const row of grouped) {
      if (row.categoryId !== category.id) continue;
      switch (row.status) {
        case "draft": {
          postCounts.drafts += row._count._all;
          break;
        }
        case "scheduled":
        case "pending": {
          postCounts.scheduled += row._count._all;
          break;
        }
        case "published": {
          postCounts.past += row._count._all;
          break;
        }
        case "failed": {
          {
            postCounts.failed += row._count._all;
            // No default
          }
          break;
        }
      }
    }
    return { ...category, postCounts };
  });
}

async function assertNameAvailable(workspace: SchedulingWorkspace, name: string, exceptId?: string) {
  const existing = await prisma.postCategory.findMany({
    where: schedulingWorkspaceWhere(workspace),
    select: { id: true, name: true },
  });
  const wanted = normalizedName(name);
  if (existing.some((category) => category.id !== exceptId && normalizedName(category.name) === wanted)) {
    throw new ConflictError(serverMessage("A category with this name already exists."));
  }
  return existing.length;
}

/** Creates a category. Write access: workspace Admin (Personal: the user). */
export async function createCategory(
  actorId: string,
  workspaceId: string | null | undefined,
  input: unknown,
): Promise<PostCategorySummary> {
  const data = createCategorySchema.parse(input);
  const workspace = await resolveSchedulingWorkspace(actorId, workspaceId, "write");
  const count = await assertNameAvailable(workspace, data.name);
  if (count >= MAX_CATEGORIES_PER_SCOPE) {
    throw new BadRequestError(
      serverMessage("You can have at most {{max}} categories.", { max: String(MAX_CATEGORIES_PER_SCOPE) }),
    );
  }
  let position = data.position;
  if (position === undefined) {
    const last = await prisma.postCategory.aggregate({
      where: schedulingWorkspaceWhere(workspace),
      _max: { position: true },
    });
    position = (last._max.position ?? -1) + 1;
  }
  const created = await prisma.postCategory.create({
    data: {
      userId: workspace.ownerId,
      workspaceId: workspace.workspaceId,
      name: data.name,
      color: data.color,
      position,
      paused: data.paused ?? false,
      shuffle: data.shuffle ?? false,
    },
    select: categorySelect,
  });
  return toSummary(created);
}

/** Loads a category the actor may access, resolving its workspace and checking the permission. */
async function resolveCategory(actorId: string, id: string, access: "read" | "write") {
  const category = await prisma.postCategory.findUnique({
    where: { id },
    select: { ...categorySelect, userId: true, workspaceId: true },
  });
  if (!category || (!category.workspaceId && category.userId !== actorId)) {
    throw new NotFoundError(serverMessage("Category not found"));
  }
  const workspace = await resolveSchedulingWorkspace(actorId, category.workspaceId, access);
  return { category, workspace };
}

export async function updateCategory(actorId: string, id: string, input: unknown): Promise<PostCategorySummary> {
  const data = updateCategorySchema.parse(input);
  const { category, workspace } = await resolveCategory(actorId, id, "write");
  if (data.name !== undefined && normalizedName(data.name) !== normalizedName(category.name)) {
    await assertNameAvailable(workspace, data.name, id);
  }
  const resuming = data.paused === false && category.paused;
  // Reject an unusable timezone before the category starts publishing again.
  if (resuming && data.timeZone) {
    const { resolveSchedulingTimeZone } = await import("@/lib/posting-slots/next-slot");
    await resolveSchedulingTimeZone(actorId, data.timeZone);
  }
  const updated = await prisma.postCategory.update({
    where: { id },
    data: {
      ...(data.name !== undefined && { name: data.name }),
      ...(data.color !== undefined && { color: data.color }),
      ...(data.position !== undefined && { position: data.position }),
      ...(data.paused !== undefined && { paused: data.paused }),
      ...(data.shuffle !== undefined && { shuffle: data.shuffle }),
    },
    select: categorySelect,
  });
  if (resuming) {
    const { reflowOverdueCategoryPosts } = await import("@/lib/posting-slots/reflow");
    await reflowOverdueCategoryPosts(actorId, id, workspace, data.timeZone);
  }
  return toSummary(updated);
}

/** Deletes a category; its posts become uncategorized and its slots are removed (cascade/SetNull). */
export async function deleteCategory(actorId: string, id: string): Promise<void> {
  await resolveCategory(actorId, id, "write");
  await prisma.postCategory.delete({ where: { id } });
}

/**
 * Workspace of a category the actor may read (null = Personal), for callers
 * that must check a scope against it before acting. A category of another
 * user's Personal scope, of a workspace the actor is not in, and a missing
 * one are all the same "Category not found".
 */
export async function getCategoryWorkspaceId(actorId: string, id: string): Promise<string | null> {
  const category = await prisma.postCategory.findUnique({
    where: { id },
    select: { userId: true, workspaceId: true },
  });
  if (!category || (!category.workspaceId && category.userId !== actorId)) {
    throw new NotFoundError(serverMessage("Category not found"));
  }
  if (category.workspaceId) {
    try {
      await resolveSchedulingWorkspace(actorId, category.workspaceId, "read");
    } catch (error) {
      if (error instanceof NotFoundError) throw new NotFoundError(serverMessage("Category not found"));
      throw error;
    }
  }
  return category.workspaceId;
}

/** Summary of a category the actor may read (route/MCP helper). */
export async function getCategory(actorId: string, id: string): Promise<PostCategorySummary> {
  const { category } = await resolveCategory(actorId, id, "read");
  return toSummary(category);
}

/**
 * Validates that a category can be attached to a post whose accounts all
 * belong to `accountWorkspaceId` (null = Personal). Returns nothing on success.
 */
export async function assertCategoryMatchesWorkspace(
  actorId: string,
  categoryId: string,
  accountWorkspaceId: string | null,
): Promise<void> {
  const { category } = await resolveCategory(actorId, categoryId, "read");
  if ((category.workspaceId ?? null) !== accountWorkspaceId) {
    throw new BadRequestError(
      serverMessage("This category belongs to a different workspace than the selected accounts."),
    );
  }
}

/**
 * Validates a post's category against its destination accounts: the category
 * must live in the same workspace as the accounts (Personal posts take
 * Personal categories). Returns the accounts' workspace id.
 */
export async function assertPostCategory(
  actorId: string,
  categoryId: string,
  accountIds: string[],
): Promise<string | null> {
  const workspaceId = await resolveAccountsWorkspace(actorId, accountIds);
  await assertCategoryMatchesWorkspace(actorId, categoryId, workspaceId);
  return workspaceId;
}
