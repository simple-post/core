import { type NextRequest, NextResponse } from "next/server";

import {
  getUserPostingSlots,
  saveSlotChanges,
  slotChangesSchema,
  listPostingSlotScopes,
  replaceScopedPostingSlots,
  scopedPostingSlotsRequestSchema,
  updateUserPostingSlots,
} from "@/lib/posting-slots/settings";
import { isBigBangEnabled, requireBigBangScheduling } from "@/lib/scheduling/access";
import { requireSchedulingSession } from "@/lib/scheduling/request-auth";
import { resolveSchedulingWorkspace } from "@/lib/scheduling/workspace-scope";
import { handleApiError } from "@/lib/utils/errors";
import { assertSupportedAccounts, isExternalRestSession } from "@/lib/youtube/api-access";

export const dynamic = "force-dynamic";

function workspaceParam(req: NextRequest): string | null {
  return new URL(req.url).searchParams.get("workspace") || null;
}

// GET /api/v1/posting-slots[?workspace=<id>]
// Everyone: `{ slots }` (Personal general slots, unchanged). BIGBANG users also
// get `scopes` (every non-empty scope incl. general) and may read a team
// workspace with `?workspace=`.
export async function GET(req: NextRequest) {
  try {
    const workspaceId = workspaceParam(req);
    const session = await requireSchedulingSession(req, workspaceId);
    const userId = session.user.id;
    if (workspaceId) await requireBigBangScheduling(userId);

    if (!(await isBigBangEnabled(userId))) {
      return NextResponse.json({ slots: await getUserPostingSlots(userId) });
    }
    const scopes = await listPostingSlotScopes(userId, workspaceId, isExternalRestSession(session));
    const slots = scopes.find((scope) => scope.accountId === null && scope.categoryId === null)?.slots ?? [];
    return NextResponse.json({ slots, scopes });
  } catch (error) {
    return handleApiError(error, req);
  }
}

// PUT /api/v1/posting-slots[?workspace=<id>]
// Replaces exactly one scope (default: Personal general slots); other scopes
// are untouched. `accountId`, `categoryId` and `workspace` are BIGBANG-only.
export async function PUT(req: NextRequest) {
  try {
    const workspaceId = workspaceParam(req);
    const session = await requireSchedulingSession(req, workspaceId);
    const userId = session.user.id;
    const body = scopedPostingSlotsRequestSchema.parse(await req.json());
    const accountId = body.accountId ?? null;
    const categoryId = body.categoryId ?? null;

    if (workspaceId || accountId || categoryId) {
      await requireBigBangScheduling(userId);
    } else if (!(await isBigBangEnabled(userId))) {
      const saved = await updateUserPostingSlots(userId, body.slots);
      return NextResponse.json({ slots: saved });
    }

    if (accountId && isExternalRestSession(session)) {
      const { ownerId } = await resolveSchedulingWorkspace(userId, workspaceId, "write");
      await assertSupportedAccounts(ownerId, [accountId]);
    }
    const saved = await replaceScopedPostingSlots(userId, { workspaceId, accountId, categoryId, slots: body.slots });
    return NextResponse.json({ slots: saved, accountId, categoryId });
  } catch (error) {
    return handleApiError(error, req);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const workspaceId = workspaceParam(req);
    const session = await requireSchedulingSession(req, workspaceId);
    const { user } = session;
    await requireBigBangScheduling(user.id);
    const { changes } = slotChangesSchema.parse(await req.json());
    if (isExternalRestSession(session)) {
      const { ownerId } = await resolveSchedulingWorkspace(user.id, workspaceId, "write");
      await assertSupportedAccounts(
        ownerId,
        changes.flatMap((c) => (c.accountId ? [c.accountId] : [])),
      );
    }
    await saveSlotChanges(user.id, workspaceId, changes);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error, req);
  }
}
