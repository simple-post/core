import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { computeNextSlotTimes, resolveSchedulingTimeZone } from "@/lib/posting-slots/next-slot";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { requireSchedulingSession } from "@/lib/scheduling/request-auth";
import { resolveSchedulingWorkspace } from "@/lib/scheduling/workspace-scope";
import { handleApiError } from "@/lib/utils/errors";
import { assertSupportedAccounts, isExternalRestSession } from "@/lib/youtube/api-access";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  after: z.string().datetime().optional(),
  sharedTime: z.literal("1").optional(),
  accountIds: z.string().min(1),
  categoryId: z.string().max(100).optional(),
  timeZone: z.string().max(100).optional(),
  excludePostId: z.string().max(100).optional(),
  workspace: z.string().max(100).optional(),
});

// GET /api/v1/posting-slots/next?accountIds=a,b[&categoryId=&timeZone=&excludePostId=&workspace=]
// The next free posting slot per platform for the selected accounts (BIGBANG).
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const query = querySchema.parse(Object.fromEntries(searchParams));
    const session = await requireSchedulingSession(req, query.workspace || null);
    const userId = session.user.id;
    await requireBigBangScheduling(userId);

    const accountIds = searchParams
      .getAll("accountIds")
      .flatMap((value) => value.split(","))
      .map((value) => value.trim())
      .filter(Boolean);

    if (isExternalRestSession(session)) {
      const { ownerId } = await resolveSchedulingWorkspace(userId, query.workspace, "read");
      await assertSupportedAccounts(ownerId, accountIds);
    }
    const timeZone = await resolveSchedulingTimeZone(userId, query.timeZone || null);
    const results = await computeNextSlotTimes({
      userId,
      workspaceId: query.workspace || null,
      categoryId: query.categoryId || null,
      accountIds,
      sharedTime: query.sharedTime === "1",
      timeZone,
      excludePostId: query.excludePostId || null,
      ...(query.after && { after: new Date(query.after) }),
    });

    const accounts = results.map((result) => ({
      accountId: result.accountId,
      platform: result.platform,
      scheduledFor: result.scheduledFor.toISOString(),
      source: result.source,
    }));
    const platforms = [...new Map(accounts.map((account) => [account.platform, account])).values()].map(
      ({ platform, scheduledFor, source }) => ({ platform, scheduledFor, source }),
    );
    return NextResponse.json({
      timeZone,
      staggered: new Set(accounts.map((account) => account.scheduledFor)).size > 1,
      accounts,
      platforms,
    });
  } catch (error) {
    return handleApiError(error, req);
  }
}
