import { type NextRequest, NextResponse } from "next/server";

import { requireBrowserSession } from "@/lib/middleware/auth";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { ApiError, BadRequestError, NotFoundError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireBrowserSession(request);
    const { userId, workspaceId } = await workspaceConnections(
      session.user.id,
      request.nextUrl.searchParams.get("workspace"),
    );
    const { id } = await params;
    const keywords = request.nextUrl.searchParams.get("q")?.trim() ?? "";
    if (keywords.length < 2 || keywords.length > 100)
      throw new BadRequestError("Enter 2 to 100 characters of a follower's name.");
    const stored = await prisma.connectedAccount.findFirst({
      where: { id, userId, workspaceId, platform: "linkedin" },
    });
    if (!stored) throw new NotFoundError("Account not found");
    if (
      process.env.LINKEDIN_MENTION_LOOKUP !== "true" ||
      !/^urn:li:organization:\d+$/.test(stored.platformAccountId) ||
      !stored.scope?.split(/[ ,]+/).includes("r_organization_followers")
    )
      throw new BadRequestError("Reconnect this LinkedIn Page with follower search permission.");
    const credentials = await refreshConnectedAccountIfNeeded(decryptConnectedAccountSecrets(stored), {
      reason: "manual",
    });
    if (credentials.error || credentials.account.credentialRefreshBlockedAt)
      throw new BadRequestError("Reconnect this LinkedIn Page before searching followers.");
    const url = new URL("https://api.linkedin.com/rest/peopleTypeahead");
    url.search = new URLSearchParams({
      q: "organizationFollowers",
      keywords,
      organization: stored.platformAccountId,
    }).toString();
    const response = await fetch(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${credentials.account.accessToken}`,
        "Linkedin-Version": "202606",
        "X-Restli-Protocol-Version": "2.0.0",
      },
    });
    if (response.status === 429 || response.status >= 500)
      throw new ApiError(
        "LinkedIn follower search is temporarily unavailable. Try again shortly.",
        response.status === 429 ? 429 : 503,
      );
    if (!response.ok)
      throw new BadRequestError(
        `LinkedIn declined follower search (HTTP ${response.status}). Verify Page access or enter the URN manually.`,
      );
    const data = (await response.json()) as { elements?: { member?: string; firstName?: string; lastName?: string }[] };
    const candidates = (data.elements ?? []).slice(0, 10).flatMap(({ member, firstName, lastName }) => {
      const name = [firstName, lastName].filter(Boolean).join(" ");
      return typeof member === "string" && /^urn:li:person:[\w-]+$/.test(member) && name ? [{ name, urn: member }] : [];
    });
    return NextResponse.json({ candidates }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, request);
  }
}
