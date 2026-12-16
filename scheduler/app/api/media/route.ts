import { type NextRequest } from "next/server";

import { getOwnedStorageKeyFromUrl } from "@simple-post/sdk";
import { z } from "zod";

import { mediaAccess, library } from "@/lib/media-library/service";
import { mediaUsage, recordSource } from "@/lib/media-library/usage";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { ownOrigin } from "@/lib/partner/local";
import { LinkError } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";
import { handleApiError } from "@/lib/utils/errors";

export async function POST(req: NextRequest) {
  try {
    if (req.headers.get("origin") !== ownOrigin()) return new Response(null, { status: 403 });
    const session = await requireBrowserSession(req);
    const input = await req.json();
    const headers = { "Cache-Control": "private, no-store" };
    const userId = session.user.id;
    if (input.action === "usage") {
      await mediaAccess(userId);
      const assetId = z.string().min(1).max(128).optional().parse(input.assetId);
      return Response.json(await mediaUsage(userId, assetId), { headers });
    }
    if (input.action === "complete" && input.sourceUrl !== undefined) {
      const source = z.string().max(4096).parse(input.sourceUrl);
      if (!getOwnedStorageKeyFromUrl(source, userId)) throw new LinkError("Invalid upload source.", 400);
      const result = await library(userId, { action: "complete", uploadId: input.uploadId });
      await recordSource(userId, source, z.string().min(1).parse(result.assetId));
      return Response.json(result, { headers });
    }
    if (input.action === "share") {
      await mediaAccess(session.user.id);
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
    return Response.json(await library(userId, input), { headers });
  } catch (error) {
    if (error instanceof LinkError) return Response.json({ error: error.message }, { status: error.status });
    return handleApiError(error, req);
  }
}
