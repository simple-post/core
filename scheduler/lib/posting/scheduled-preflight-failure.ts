import { prisma } from "@/lib/prisma";
import type { SocialPost } from "@/types";

export const SCHEDULED_PREFLIGHT_VALIDATION_FAILED = "SCHEDULED_PREFLIGHT_VALIDATION_FAILED";

export async function isConfirmedUnattemptedScheduledPost(post: SocialPost & { updatedAt: Date }): Promise<boolean> {
  if (
    post.publishedAt ||
    Object.keys(post.accountResults ?? {}).length > 0 ||
    Object.keys(post.threadResults ?? {}).length > 0
  ) {
    return false;
  }

  if (post.errorDetails?.code !== SCHEDULED_PREFLIGHT_VALIDATION_FAILED) {
    const message = post.errorMessage;
    if (
      post.errorDetails?.code !== undefined ||
      !message?.startsWith("Scheduled post failed validation: ") ||
      post.errorDetails?.error !== message
    ) {
      return false;
    }

    // Older scheduler rows recorded the error and stack together before the first provider call.
    // The public post snapshot strips stacks, so check the stored error type without returning it.
    const legacyFailure = await prisma.post.findFirst({
      where: {
        id: post.id,
        status: "failed",
        updatedAt: post.updatedAt,
        errorDetails: { path: ["stack"], string_starts_with: `ValidationError: ${message}\n` },
      },
      select: { id: true },
    });
    if (!legacyFailure) return false;
  }

  return (await prisma.publishAttempt.count({ where: { postId: post.id } })) === 0;
}
