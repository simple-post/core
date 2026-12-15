import { type NextRequest } from "next/server";

import { mediaAccess, library } from "@/lib/media-library/service";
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
    return Response.json(await library(session.user.id, input), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof LinkError) return Response.json({ error: error.message }, { status: error.status });
    return handleApiError(error, req);
  }
}
