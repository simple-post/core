import { type NextRequest, NextResponse } from "next/server";

import { allowedPlatforms } from "@/lib/import-external";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { configureNativeTracking } from "@/lib/native-posts/import";
import { prisma } from "@/lib/prisma";
import { handleApiError, BadRequestError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import type { AccountResultsMap } from "@/types";

async function configure(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireBrowserSession(req);
    const { userId, workspaceId } = await workspaceConnections(
      session.user.id,
      req.nextUrl.searchParams.get("workspace"),
      true,
    );
    const { id } = await params;
    return NextResponse.json(await configureNativeTracking(userId, workspaceId, id, req.method === "POST"), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleApiError(error, req);
  }
}

export { configure as POST, configure as DELETE };

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireBrowserSession(req);
    const { userId, workspaceId } = await workspaceConnections(
      session.user.id,
      req.nextUrl.searchParams.get("workspace"),
    );
    const { id: accountId } = await params;
    const before = req.nextUrl.searchParams.get("before");
    const account = await prisma.connectedAccount.findFirst({
      where: { id: accountId, userId, workspaceId, platform: { in: await allowedPlatforms(userId, session.user.id) } },
      select: { id: true },
    });
    if (!account) throw new NotFoundError("Connected account not found");
    const scope = { userId, importedNativeAccountId: accountId, importedNativeAccount: { workspaceId, userId } };
    const cursor = before
      ? await prisma.post.findFirst({ where: { ...scope, id: before }, select: { id: true, publishedAt: true } })
      : null;
    if (before && !cursor?.publishedAt) throw new BadRequestError("Invalid post history cursor.");
    const rows = await prisma.post.findMany({
      where: {
        ...scope,
        ...(cursor?.publishedAt && {
          OR: [{ publishedAt: { lt: cursor.publishedAt } }, { publishedAt: cursor.publishedAt, id: { lt: cursor.id } }],
        }),
      },
      select: { id: true, message: true, publishedAt: true, accountResults: true },
      orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
      take: 21,
    });
    const posts = rows.slice(0, 20).map((row) => {
      const result = (row.accountResults as AccountResultsMap | null)?.[accountId];
      return { id: row.id, message: row.message, publishedAt: row.publishedAt, url: result?.postUrl };
    });
    return NextResponse.json(
      { posts, next: rows.length > 20 ? posts.at(-1)?.id : null },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
