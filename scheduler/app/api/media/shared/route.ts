import { mediaAccess } from "@/lib/media-library/service";
import { prisma } from "@/lib/prisma";
import { hashApiKey } from "@/lib/security/api-keys";
export async function GET(req: Request) {
  const token = req.headers.get("authorization")?.match(/^Bearer (sp_api_[A-Za-z0-9_-]{43})$/)?.[1];
  if (token) {
    const key = await prisma.apiKey.findFirst({
      where: {
        tokenHash: hashApiKey(token),
        revokedAt: null,
        partnerConnection: { phase: "active", shareMedia: true },
      },
      select: { userId: true },
    });
    if (key) {
      try {
        const tier = await mediaAccess(key.userId);
        return Response.json({ subject: key.userId, tier }, { headers: { "Cache-Control": "no-store" } });
      } catch {
        return new Response(null, { status: 403 });
      }
    }
  }
  return new Response(null, { status: 404 });
}
