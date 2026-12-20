import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { searchInstagramTags } from "@/lib/accounts/instagram-search";
import { requireInstagramDiscovery, requireBigBang } from "@/lib/features";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

const search = z.object({ kind: z.enum(["partner", "location", "product"]), q: z.string().trim().min(2).max(100) });
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await requireBrowserSession(req);
    await requireBigBang(user.id);
    const { id } = await params;
    const { kind, q } = search.parse(Object.fromEntries(req.nextUrl.searchParams));
    if (kind === "product") await requireInstagramDiscovery(user.id);
    const account = await prisma.connectedAccount.findFirst({ where: { id, platform: "instagram" } });
    if (!account) return new NextResponse(null, { status: 404 });
    const workspace = await workspaceConnections(user.id, account.workspaceId);
    if (!workspace.canEdit || account.userId !== workspace.userId) return new NextResponse(null, { status: 403 });
    if (kind === "product" && user.id !== account.userId) await requireInstagramDiscovery(account.userId);
    const { accessToken, tokenMetadata } = decryptConnectedAccountSecrets(account);
    if (!usesInstagramFacebookLogin(tokenMetadata)) return new NextResponse(null, { status: 400 });
    try {
      const results = await searchInstagramTags(account.platformAccountId, accessToken, kind, q);
      return NextResponse.json({ results }, { headers: { "Cache-Control": "private, no-store" } });
    } catch {
      return NextResponse.json({ canConnect: workspace.canConnect, workspaceId: account.workspaceId }, { status: 502 });
    }
  } catch (error) {
    return handleApiError(error, req);
  }
}
