import { createHash, randomUUID } from "node:crypto";

import { normalizePlatformId } from "@/components/visual/platforms";
import { assertCanCreatePost, lockUserForQuota, toBillingSocialAccounts } from "@/lib/billing/subscriptions";
import { PostsModel } from "@/lib/db";
import { getCredentialIssuesForPublishTime } from "@/lib/oauth/credential-health";
import { LinkError } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";
import { requiredDraftImageFittingErrors } from "@/lib/validation/draft-image-fitting";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import { commandSchema } from "@/lib/workspaces/contracts";
import { saveFile } from "@/lib/workspaces/files";
import { runCommand } from "@/lib/workspaces/posts";
import type { AccountOptionsMap, MediaFile } from "@/types";

import { temporary } from "./assets";

import type { Batch, Config } from "./plan";
import type { Receipt } from "./receipts";
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;
export async function prepare(
  userId: string,
  name: string,
  config: Config,
  row: Batch,
  platformId: string,
  media: MediaFile[],
  selected = [{ id: row.accountId, platform: platformId }],
  receipt?: Receipt,
) {
  const { workspaceId, action } = config;
  const variants = selected.map(({ id: accountId, platform: target }) => {
    const platform = normalizePlatformId(target);
    const options =
      platform === "youtube"
        ? { youtube: { title: (row.caption.split("\n")[0] || name).slice(0, 100), privacyStatus: row.privacy } }
        : {};
    return { platform, accountId, options, caption: row.caption };
  });
  if (workspaceId) {
    const actor = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, name: true, email: true, emailVerified: true },
    });
    return async (tx: Tx) => {
      const fileIds: string[] = [];
      for (const file of media) {
        const copy = await temporary(file, (path) => saveFile(actor, workspaceId, file.filename, path, undefined, tx));
        fileIds.push(copy.id);
      }
      const newPostId = receipt?.postId ?? randomUUID();
      const revision = Number(receipt?.stamp ?? 0);
      if (
        receipt &&
        !(await tx.teamPost.findFirst({
          where: {
            id: newPostId,
            workspaceId,
            revision,
            deliveredAt: null,
            state: { kind: { in: ["draft", "review"] } },
          },
        }))
      )
        throw new LinkError("This team post changed or was released. Check the workspace.");
      const cmd = commandSchema.parse({
        ...(receipt ? { action: "edit", postId: newPostId, revision } : { action: "createPost" }),
        plannedAt: row.at,
        ownerId: userId,
        dueAt: null,
        variants: variants.map((v) => ({ ...v, fileIds })),
      });
      if (cmd.action !== "createPost" && cmd.action !== "edit") throw new LinkError("Invalid team post.");
      const opts = { transaction: tx, newPostId };
      await runCommand(actor, workspaceId, cmd, opts);
      if (action === "review")
        await runCommand(actor, workspaceId, { action: "submit", postId: newPostId, revision: revision + 1 }, opts);
      return { postId: newPostId, fileIds };
    };
  }
  const draft = action === "draft";
  const accountIds = selected.map((a) => a.id);
  const accountOptions: AccountOptionsMap = Object.fromEntries(variants.map((v) => [v.accountId, v.options]));
  const scheduledFor = new Date(row.at);
  const data = { message: row.caption, media, accountIds, accountOptions };
  const validation = await validatePostForAccounts({ ...data, userId, checkAccountReadiness: !draft });
  const fitting = await requiredDraftImageFittingErrors({
    errors: validation.summary.errors,
    postingMode: draft ? "draft" : "schedule",
    userId,
  });
  if (validation.accounts.length !== accountIds.length || (!draft && !validation.summary.isValid) || fitting.length > 0)
    throw new LinkError(
      "Check this post for " +
        variants.map((v) => v.platform).join(", ") +
        ". " +
        (validation.summary.errors[0]?.message?.slice(0, 320) || "Verify the account and photo sizes."),
    );
  const issues = draft ? [] : await getCredentialIssuesForPublishTime({ accountIds, publishAt: scheduledFor, userId });
  if (issues.length > 0) throw new LinkError("Reconnect the account before scheduling.");
  return async (tx: Tx) => {
    await lockUserForQuota(tx, userId);
    await assertCanCreatePost(userId, tx, {
      action: draft ? "create_draft_post" : "create_schedule_post",
      socialAccounts: toBillingSocialAccounts(validation.accounts),
      threadSegments: 1,
      isDraft: draft,
      isExistingPostUpdate: !!receipt,
    });
    const model = new PostsModel(userId);
    if (
      receipt &&
      (receipt.action === "review" ||
        (receipt.action === "schedule" && Date.parse(receipt.row.at) <= Date.now()) ||
        !(await tx.post.findFirst({
          where: {
            id: receipt.postId,
            userId,
            workspaceReviewId: null,
            updatedAt: new Date(receipt.stamp),
            status: receipt.action === "draft" ? "draft" : "scheduled",
          },
        })))
    )
      throw new LinkError("Calendar post changed or is already publishing. Review it in Posts.");
    const post = receipt
      ? await model.updatePost(
          receipt.postId,
          { ...data, scheduledFor, status: draft ? "draft" : "scheduled" },
          { status: receipt.action === "draft" ? "draft" : "scheduled", updatedAt: new Date(receipt.stamp) },
          tx,
        )
      : await model.createPost({ ...data, scheduledFor, status: draft ? "draft" : "scheduled" }, userId, tx);
    await tx.mediaSource.createMany({
      data: media.map((file, i) => ({
        userId,
        urlHash: createHash("sha256").update(file.url).digest("hex"),
        assetId: row.assetIds[i],
        additionalAssetIds: row.format === "video" ? row.assetIds.slice(1) : [],
      })),
      skipDuplicates: true,
    });
    return { postId: post.id, fileIds: [] };
  };
}
