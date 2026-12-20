import { THREADS_REPLY_ID_PATTERN } from "@simple-post/sdk/validation";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { DEFAULT_REPOST_SETTINGS } from "@/lib/repost/settings";
import { BadRequestError } from "@/lib/utils/errors";

import { createPost, createPostSchema } from "./posts";

export const replyToPostSchema = z.strictObject({
  accountId: z.string().trim().min(1).describe("One personal Threads account ID from list_accounts."),
  parentPostId: z
    .string()
    .regex(THREADS_REPLY_ID_PATTERN)
    .describe("Exact numeric Threads media ID as a string. Never use a URL, shortcode or SimplePost ID."),
  message: z.string().regex(/\S/u).describe("Text to publish as a reply now."),
  media: createPostSchema.shape.media.describe("Optional images or video for this reply."),
  idempotencyKey: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .describe("Unique key for this reply. Reuse unchanged only for retries of the same request."),
});

export async function replyToPost(userId: string, input: z.infer<typeof replyToPostSchema>) {
  const { accountId, parentPostId, message, media, idempotencyKey } = input;
  // Other platforms may ignore replyToId and publish a standalone post.
  const account = await prisma.connectedAccount.findFirst({
    where: { userId, workspaceId: null, id: accountId, platform: "threads" },
    select: { id: true },
  });
  if (!account) throw new BadRequestError("Choose a connected personal Threads account from list_accounts.");

  const result = await createPost(
    userId,
    {
      accountIds: [accountId],
      accountOptions: { [accountId]: { replyToId: parentPostId } },
      message,
      media,
      idempotencyKey,
      postingMode: "now",
    },
    DEFAULT_REPOST_SETTINGS,
  );
  // create_post shares the per-user key space and may replay an unrelated saved post.
  if (
    result.summary.replayed &&
    (result.post.accountIds.length !== 1 ||
      result.post.accountIds[0] !== accountId ||
      result.post.accountOptions[accountId]?.replyToId !== parentPostId ||
      result.message !== message)
  ) {
    throw new BadRequestError(
      "This idempotency key belongs to a different post. Inspect the original before publishing.",
    );
  }
  return result;
}
