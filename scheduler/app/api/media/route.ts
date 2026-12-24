import { type NextRequest } from "next/server";

import { getOwnedStorageKeyFromUrl } from "@simple-post/sdk";
import { z } from "zod";

import { connectedAlbums, mediaScope, library } from "@/lib/media-library/service";
import { mediaUsage, recordSource } from "@/lib/media-library/usage";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { localReviewUser } from "@/lib/middleware/origin";
import { ownOrigin } from "@/lib/partner/local";
import { LinkError } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";
import { handleApiError } from "@/lib/utils/errors";

export async function POST(req: NextRequest) {
  try {
    const reviewer = localReviewUser(req.headers);
    if (!reviewer && req.headers.get("origin") !== ownOrigin()) return new Response(null, { status: 403 });
    const session = await requireBrowserSession(req);
    if (reviewer && session.user.id !== reviewer) return new Response(null, { status: 403 });
    const input = await req.json();
    const headers = { "Cache-Control": "private, no-store" };
    const userId = session.user.id;
    const workspaceId = await mediaScope(userId, input.workspaceId);
    if (input.action === "directory") return Response.json(await connectedAlbums(userId, workspaceId), { headers });
    if (input.action === "usage") {
      const assetId = z.string().min(1).max(128).optional().parse(input.assetId);
      return Response.json(await mediaUsage(userId, assetId, workspaceId), { headers });
    }
    if (input.action === "complete" && input.sourceUrl !== undefined) {
      const source = z.string().max(4096).parse(input.sourceUrl);
      if (!getOwnedStorageKeyFromUrl(source, userId)) throw new LinkError("Invalid upload source.", 400);
      const result = await library(userId, { action: "complete", uploadId: input.uploadId }, workspaceId);
      if (!workspaceId) await recordSource(userId, source, z.string().min(1).parse(result.assetId));
      return Response.json(result, { headers });
    }
    if (input.action === "share") {
      if (workspaceId) throw new LinkError("Connections are personal.", 403);
      const match = {
        userId: session.user.id,
        id: String(input.connectionId),
        phase: "active",
        issuedKey: { revokedAt: null },
      };
      if (typeof input.enabled === "boolean")
        await prisma.partnerConnection.updateMany({ where: match, data: { shareMedia: input.enabled } });
      return Response.json({
        enabled: !!(await prisma.partnerConnection.findFirst({
          where: { ...match, shareMedia: true },
          select: { id: true },
        })),
      });
    }
    const result = await library(userId, input, workspaceId);
    if (input.action === "deleteAlbum")
      await prisma.seriesAlbum.deleteMany({
        where: { albumId: z.string().parse(input.albumId), workspaceId, userId: workspaceId ? null : userId },
      });
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof LinkError) return Response.json({ error: error.message }, { status: error.status });
    return handleApiError(error, req);
  }
}
