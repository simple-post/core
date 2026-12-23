import { after, type NextRequest } from "next/server";

import { z } from "zod";

import { mediaScope } from "@/lib/media-library/service";
import { albumRequests, albumCommand } from "@/lib/media-series/albums";
import { video, videoPreviewPhoto, videoStages } from "@/lib/media-series/assets";
import { scheduleDays } from "@/lib/media-series/day-run";
import { dayRequests, dayAgent, deleteDayDraft, listDays, saveDays } from "@/lib/media-series/day-store";
import { batchSchema, rowsSchema, sourceSchema, startSchema } from "@/lib/media-series/plan";
import { control, runSeries, start } from "@/lib/media-series/runner";
import {
  captions,
  exclusions,
  filterPhotos,
  inventory,
  originals,
  pick,
  reservations,
  setup,
  summaries,
} from "@/lib/media-series/sources";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { localReviewUser } from "@/lib/middleware/origin";
import { ownOrigin } from "@/lib/partner/local";
import { LinkError } from "@/lib/partner/protocol";
import { runPhotoVideoQueue } from "@/lib/photo-video/service";
import { handleApiError } from "@/lib/utils/errors";

const requests = z.discriminatedUnion("action", [
  ...albumRequests,
  ...dayRequests,
  z.object({ action: z.literal("setup") }),
  z.object({ action: z.literal("status") }),
  z.object({
    action: z.literal("preview"),
    source: sourceSchema,
    limit: z.int().min(1).max(12),
    browse: z.int().min(0).optional(),
  }),
  z.object({
    action: z.literal("captions"),
    workspaceId: z.string().min(1).max(128).nullable(),
    rows: rowsSchema,
    brief: z.string().max(400),
  }),
  z.object({ action: z.literal("render"), row: batchSchema }),
  z.object({ action: z.literal("start"), plan: startSchema }),
  z.object({ action: z.enum(["pause", "resume", "cancel"]), id: z.uuid() }),
]);
async function execute(userId: string, input: z.infer<typeof requests>, workspaceId: string | null) {
  switch (input.action) {
    case "dayList": {
      return videoStages(userId, await listDays(userId, workspaceId));
    }
    case "dayDelete": {
      return deleteDayDraft(userId, workspaceId, input.id, input.revision);
    }
    case "daySave": {
      return saveDays(userId, workspaceId, input);
    }
    case "dayAgent": {
      return dayAgent(userId, workspaceId, input);
    }
    case "daySchedule": {
      const result = await scheduleDays(userId, workspaceId, input.id, input.revision);
      after(() => runSeries(result.runId));
      return result;
    }
    case "lineup":
    case "save":
    case "create":
    case "replace":
    case "regroup": {
      return albumCommand(userId, workspaceId, input);
    }
    case "setup": {
      return setup(userId, workspaceId);
    }
    case "status": {
      const plans = await summaries(userId, workspaceId);
      // Continue a long batch after the worker time budget, even between cron ticks.
      const due = plans.find((p) => p.status === "active" && p.pending.length > 0 && p.nextAt.getTime() <= Date.now());
      if (due) after(() => runSeries(due.id));
      return plans;
    }
    case "preview": {
      const list = await inventory(userId, input.source, workspaceId);
      const used = await exclusions(userId, list, workspaceId);
      const matches = await filterPhotos(userId, input.source, list, workspaceId);
      const excluded = new Set([...used, ...(await reservations(userId, undefined, workspaceId))]);
      if (input.browse !== undefined) {
        const ids = pick(
          matches,
          { ...input.source, order: "ordered", size: 1 },
          excluded,
          Number.MAX_SAFE_INTEGER,
        ).flat();
        const page = ids.slice(input.browse, input.browse + 40);
        const photos = await originals(userId, page, workspaceId);
        const byId = new Map(photos.map((item) => [item.id, item]));
        return { total: ids.length, items: page.map((id) => byId.get(id)) };
      }
      const groups = pick(matches, input.source, excluded, input.limit, true);
      if (groups.some((g) => g.length > 10))
        throw new LinkError("A section has more than 10 unused photos. Choose smaller batches.");
      return { groups, items: await originals(userId, groups.flat(), workspaceId) };
    }
    case "captions": {
      return captions(userId, input.workspaceId, input.rows, input.brief, workspaceId);
    }
    case "render": {
      await originals(userId, input.row.assetIds, workspaceId);
      const result = await video(userId, input.row, workspaceId);
      if (!result.file)
        after(async () => {
          await runPhotoVideoQueue(result.id);
        });
      return { stage: result.stage, url: result.file?.url ?? null };
    }
    case "start": {
      if (input.plan.config.workspaceId !== workspaceId) throw new LinkError("Check your workspace.", 403);
      if (input.plan.config.repeat) throw new LinkError("Review the current posts before starting a new series.");
      input.plan.config.scoped = true;
      const id = await start(userId, input.plan);
      after(() => runSeries(id));
      return { id };
    }
    default: {
      await control(userId, input.id, input.action, workspaceId);
      if (input.action === "resume") after(() => runSeries(input.id));
      return summaries(userId, workspaceId);
    }
  }
}

export async function POST(req: NextRequest) {
  try {
    const reviewer = localReviewUser(req.headers);
    if (!reviewer && req.headers.get("origin") !== ownOrigin()) return new Response(null, { status: 403 });
    const session = await requireBrowserSession(req);
    if (reviewer && session.user.id !== reviewer) return new Response(null, { status: 403 });
    const userId = session.user.id;
    const body = await req.json();
    const workspaceId = await mediaScope(userId, body.workspaceId);
    if (body.action === "previewPhoto") {
      const assetId = z.string().min(1).max(128).parse(body.assetId);
      const photo = await videoPreviewPhoto(userId, assetId, workspaceId);
      return new Response(new Uint8Array(photo), {
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": "private, no-store",
          "Cross-Origin-Resource-Policy": "same-origin",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const input = requests.safeParse(body);
    if (!input.success) throw new LinkError("Check your selection, workspace and series settings.");
    return Response.json(await execute(userId, input.data, workspaceId), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof LinkError) return Response.json({ error: error.message }, { status: error.status });
    return handleApiError(error, req);
  }
}
