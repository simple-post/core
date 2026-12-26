import { PostsModel } from "@/lib/db";
import { personalPostScope } from "@/lib/native-posts/personal";
import { prisma } from "@/lib/prisma";
import { assertNoUnresolvedQuotes } from "@/lib/quote/source";
import { deleteAccountOptionFiles, deleteMediaFiles } from "@/lib/utils/media-cleanup";

export interface PostSeries {
  /** Scheduled posts of one repeating post, in publishing order. */
  posts: { id: string; scheduledFor: string | null }[];
  /** A longer series creates its next post after each publication. */
  continues: boolean;
}

/**
 * Repeats are separate posts that share a root (`recycledFromId`), or one post that carries the rule
 * for the next one. A single scheduled copy of an old post is not a series.
 */
export async function scheduledSeries(userId: string): Promise<PostSeries[]> {
  const posts = await prisma.post.findMany({
    where: { ...personalPostScope, userId, status: "scheduled", workspaceReviewId: null },
    select: { id: true, recycledFromId: true, scheduledFor: true, repeatRule: true },
    orderBy: { scheduledFor: "asc" },
  });
  const families = new Map<string, typeof posts>();
  for (const post of posts) {
    const root = post.recycledFromId ?? post.id;
    families.set(root, [...(families.get(root) ?? []), post]);
  }
  return [...families.values()].flatMap((family) => {
    const continues = family.some((post) => post.repeatRule !== null);
    if (family.length < 2 && !continues) return [];
    return [
      {
        posts: family.map((post) => ({ id: post.id, scheduledFor: post.scheduledFor?.toISOString() ?? null })),
        continues,
      },
    ];
  });
}

/** Deletes every post of the series that is still scheduled. Published posts stay. */
export async function deleteScheduledSeries(userId: string, postId: string): Promise<number> {
  const all = await scheduledSeries(userId);
  const series = all.find((entry) => entry.posts.some((post) => post.id === postId));
  if (!series) return 0;
  // Checked for all of them first, so a refusal deletes nothing.
  for (const { id } of series.posts) await assertNoUnresolvedQuotes(userId, id);
  const repository = new PostsModel(userId);
  let deleted = 0;
  // Last first: an interrupted run leaves the nearest posts, and each delete frees only its own media.
  for (const { id } of series.posts.toReversed()) {
    const post = await repository.getPostById(id);
    if (post?.status !== "scheduled") continue;
    // Refused when the publisher picked the post up in the meantime.
    await repository.deletePost(id, post.updatedAt);
    await Promise.all([
      deleteMediaFiles(userId, [...post.media, ...(post.thread ?? []).flatMap((segment) => segment.media ?? [])]),
      deleteAccountOptionFiles(userId, post.accountOptions),
    ]);
    deleted++;
  }
  return deleted;
}
