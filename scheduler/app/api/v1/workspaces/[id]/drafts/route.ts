import { createHash } from "node:crypto";
import { unlink } from "node:fs/promises";

import { type NextRequest, NextResponse } from "next/server";

import { PlatformSchema } from "@simple-post/sdk";
import { z } from "zod";

import { normalizePlatformId } from "@/components/visual/platforms";
import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { resolveUploadSource } from "@/lib/mcp/tools/media";
import { partnerWorkspaceUser } from "@/lib/partner/workspace-access";
import { prisma } from "@/lib/prisma";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { authorize, lockWorkspace, membership } from "@/lib/workspaces/access";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { saveFile } from "@/lib/workspaces/files";
import { runCommand } from "@/lib/workspaces/posts";
import { assertSupportedAccounts } from "@/lib/youtube/api-access";
const input = z.object({
  accountIds: z.array(z.string().min(1)).max(50),
  message: z.string().max(100_000),
  media: z
    .array(z.object({ url: z.url(), filename: z.string().min(1).max(255), contentType: z.string().optional() }))
    .min(1)
    .max(35),
  idempotencyKey: z.uuid(),
  postingMode: z.literal("draft"),
});
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const files: Awaited<ReturnType<typeof resolveUploadSource>>[] = [];
  try {
    const actor = await partnerWorkspaceUser(req);
    const { id: workspaceId } = await params;
    const scope = await workspaceConnections(actor.id, workspaceId);
    authorize(await membership(prisma, workspaceId, actor.id), "edit");
    const body = input.parse(await req.json());
    await assertSupportedAccounts(scope.userId, body.accountIds);
    const id = createHash("sha256")
      .update(JSON.stringify([actor.id, workspaceId, body.idempotencyKey]))
      .digest("hex");
    const existing = await prisma.teamPost.findFirst({ where: { workspaceId, id }, select: { id: true } });
    if (!existing) {
      const ids = [...new Set(body.accountIds)];
      const accounts = await prisma.connectedAccount.findMany({
        where: { id: { in: ids }, workspaceId, userId: scope.userId },
        select: { id: true, platform: true, tokenMetadata: true },
      });
      if (accounts.length !== ids.length || accounts.some((a) => isPreviewOnlyTokenMetadata(a.tokenMetadata)))
        throw new BadRequestError("Choose accounts connected to this workspace.");
      const platforms = ids.map((accountId) => ({
        accountId,
        platform: PlatformSchema.parse(normalizePlatformId(accounts.find((a) => a.id === accountId)!.platform)),
      }));
      for (const media of body.media)
        files.push(
          await resolveUploadSource({ url: media.url, filename: media.filename, mimeType: media.contentType }),
        );
      await prisma.$transaction(
        async (tx) => {
          await lockWorkspace(tx, workspaceId);
          authorize(await membership(tx, workspaceId, actor.id), "edit");
          if (await tx.teamPost.findUnique({ where: { id }, select: { id: true } })) return;
          const fileIds: string[] = [];
          for (const file of files) {
            const saved = await saveFile(actor, workspaceId, file.filename, file.tempPath, undefined, tx);
            fileIds.push(saved.id);
          }
          await runCommand(
            actor,
            workspaceId,
            {
              action: "createPost",
              title: body.message.trim().slice(0, 80) || files[0].filename.slice(0, 80),
              ownerId: null,
              dueAt: null,
              plannedAt: new Date(Date.now() + 86_400_000).toISOString(),
              variants: (platforms.length > 0 ? platforms : [{ accountId: null, platform: "x" as const }]).map(
                (target) => ({ ...target, destination: null, fileIds, caption: body.message, options: {} }),
              ),
            },
            { transaction: tx, newPostId: id },
          );
        },
        { timeout: 120_000 },
      );
    }
    return NextResponse.json({ post: { id, status: "draft" } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, req);
  } finally {
    await Promise.all(files.map((file) => unlink(file.tempPath).catch(() => {})));
  }
}
