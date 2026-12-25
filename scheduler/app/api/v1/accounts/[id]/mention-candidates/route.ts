import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { lookupMentionCandidates } from "@/lib/accounts/mention-candidates";
import { requireEngagement } from "@/lib/engagement";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { hasAllowedOrigin } from "@/lib/middleware/origin";
import { BadRequestError, ForbiddenError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

const requestSchema = z.object({
  query: z.string().trim().min(1).max(300),
  mode: z.enum(["exact", "search"]),
  workspaceId: z.string().min(1).max(150).optional(),
});

type Context = { params: Promise<{ id: string }> };
const privateHeaders = { "Cache-Control": "private, no-store" };

export async function POST(request: NextRequest, { params }: Context) {
  try {
    if (!hasAllowedOrigin(request)) throw new ForbiddenError();
    const session = await requireBrowserSession(request);
    await requireEngagement(session.user.id);
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      throw new BadRequestError("Send a JSON lookup request.");
    const input = requestSchema.safeParse(await request.json().catch(() => undefined));
    if (!input.success) throw new BadRequestError("Enter a valid lookup query, mode and workspace.");
    const { workspaceId, query, mode } = input.data;
    const owner = await workspaceConnections(session.user.id, workspaceId ?? null);
    const { id: accountId } = await params;
    const result = await lookupMentionCandidates({ ...owner, actorId: session.user.id, accountId, query, mode });
    return NextResponse.json(result, { headers: privateHeaders });
  } catch (error) {
    return handleApiError(error, request);
  }
}

/** Preserve the original LinkedIn-only read endpoint for older composers. */
export async function GET(request: NextRequest, { params }: Context) {
  try {
    const session = await requireBrowserSession(request);
    await requireEngagement(session.user.id);
    const owner = await workspaceConnections(session.user.id, request.nextUrl.searchParams.get("workspace"));
    const { id: accountId } = await params;
    const { candidates } = await lookupMentionCandidates({
      ...owner,
      actorId: session.user.id,
      accountId,
      query: request.nextUrl.searchParams.get("q") ?? "",
      mode: "search",
      linkedinOnly: true,
    });
    return NextResponse.json(
      { candidates: candidates.map(({ name, id }) => ({ name, urn: id })) },
      { headers: privateHeaders },
    );
  } catch (error) {
    return handleApiError(error, request);
  }
}
