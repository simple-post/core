import { Prisma } from "@prisma/client";

import { createLogger, serializeError } from "@/lib/logger";
import { commentOnAccounts, type PostingObservabilityContext } from "@/lib/posting";
import { prisma } from "@/lib/prisma";
import { sanitizeForJson } from "@/lib/utils/errors";
import type { AccountOptionsMap, AccountResultsMap } from "@/types";

import { summarizeFirstCommentOutcome } from "./results";
import { buildFirstCommentTargets, type FirstCommentTargetAccount } from "./targets";

const log = createLogger("first-comment");

export interface ImmediateFirstCommentInput {
  postId: string;
  userId: string;
  text: string;
  accounts: FirstCommentTargetAccount[];
  accountResults: AccountResultsMap | null | undefined;
  accountOptions?: AccountOptionsMap | null;
  observability?: PostingObservabilityContext;
}

/**
 * Executes an immediate first comment (delayMinutes === 0) right after a post
 * is published. Never throws: the parent post is already published, so any
 * failure is recorded on the post's firstComment* columns without affecting the
 * post status.
 */
export async function executeImmediateFirstComment(input: ImmediateFirstCommentInput): Promise<void> {
  const text = input.text.trim();
  const targets = buildFirstCommentTargets({
    accountResults: input.accountResults,
    accountOptions: input.accountOptions,
    accounts: input.accounts,
  });

  if (!text || targets.length === 0) {
    await prisma.post.update({
      where: { id: input.postId },
      data: {
        firstCommentStatus: "not_applicable",
        firstCommentDueAt: null,
        firstCommentErrorMessage: null,
        firstCommentErrorDetails: Prisma.DbNull,
      },
    });
    return;
  }

  try {
    const results = await commentOnAccounts(input.userId, text, targets, input.accountOptions ?? undefined, {
      ...input.observability,
      postId: input.postId,
      content: text,
    });
    const outcome = summarizeFirstCommentOutcome(results);
    const firstCommentResults = outcome.firstCommentResults as unknown as Prisma.InputJsonValue;

    if (
      results.some((result) => !result.success) &&
      results.filter((result) => !result.success).every((result) => result.error === "LOCAL_RATE_LIMIT")
    ) {
      await prisma.post.update({
        where: { id: input.postId },
        data: {
          firstCommentStatus: "scheduled",
          firstCommentDueAt: new Date(Date.now() + 60_000),
          firstCommentResults,
        },
      });
      return;
    }

    if (outcome.summary.overallSuccess) {
      await prisma.post.update({
        where: { id: input.postId },
        data: {
          firstCommentStatus: "completed",
          firstCommentedAt: new Date(),
          firstCommentResults,
          firstCommentErrorMessage: null,
          firstCommentErrorDetails: Prisma.DbNull,
        },
      });
      return;
    }

    await prisma.post.update({
      where: { id: input.postId },
      data: {
        firstCommentStatus: "failed",
        firstCommentResults,
        firstCommentErrorMessage: outcome.errorMessage,
        firstCommentErrorDetails: (outcome.errorDetails ?? Prisma.DbNull) as Prisma.InputJsonValue,
      },
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error while posting first comment";
    log.error({ err: serializeError(error), postId: input.postId }, "Immediate first comment failed");
    await prisma.post.update({
      where: { id: input.postId },
      data: {
        firstCommentStatus: "failed",
        firstCommentErrorMessage: errorMessage,
        firstCommentErrorDetails: sanitizeForJson({
          error: errorMessage,
        }) as Prisma.InputJsonValue,
      },
    });
  }
}
