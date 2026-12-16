import { after, type NextRequest } from "next/server";

import { z } from "zod";

import { mediaAccess } from "@/lib/media-library/service";
import { video } from "@/lib/media-series/assets";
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
import { ownOrigin } from "@/lib/partner/local";
import { LinkError } from "@/lib/partner/protocol";
import { runPhotoVideoQueue } from "@/lib/photo-video/service";
import { handleApiError } from "@/lib/utils/errors";

const requests = z.discriminatedUnion("action", [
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
async function execute(userId: string, input: z.infer<typeof requests>) {
  switch (input.action) {
    case "setup": {
      return setup(userId);
    }
    case "status": {
      const plans = await summaries(userId);
      // Continue a long batch after the worker time budget, even between cron ticks.
      const due = plans.find((p) => p.status === "active" && p.pending.length > 0 && p.nextAt.getTime() <= Date.now());
      if (due) after(() => runSeries(due.id));
      return plans;
    }
    case "preview": {
      const list = await inventory(userId, input.source);
      const used = await exclusions(userId, list);
      const matches = await filterPhotos(userId, input.source, list);
      const excluded = new Set([...used, ...(await reservations(userId))]);
      if (input.browse !== undefined) {
        const ids = pick(
          matches,
          { ...input.source, order: "ordered", size: 1 },
          excluded,
          Number.MAX_SAFE_INTEGER,
        ).flat();
        const page = ids.slice(input.browse, input.browse + 40);
        return { total: ids.length, items: await originals(userId, page) };
      }
      const groups = pick(matches, input.source, excluded, input.limit, true);
      if (groups.some((g) => g.length > 10))
        throw new LinkError("A section has more than 10 unused photos. Choose smaller batches.");
      return { groups, items: await originals(userId, groups.flat()) };
    }
    case "captions": {
      return captions(userId, input.workspaceId, input.rows, input.brief);
    }
    case "render": {
      await originals(userId, input.row.assetIds);
      const result = await video(userId, input.row);
      if (!result.file)
        after(async () => {
          await runPhotoVideoQueue(result.id);
        });
      return { url: result.file?.url ?? null };
    }
    case "start": {
      const id = await start(userId, input.plan);
      after(() => runSeries(id));
      return { id };
    }
    default: {
      await control(userId, input.id, input.action);
      if (input.action === "resume") after(() => runSeries(input.id));
      return summaries(userId);
    }
  }
}

export async function POST(req: NextRequest) {
  try {
    if (req.headers.get("origin") !== ownOrigin()) return new Response(null, { status: 403 });
    const session = await requireBrowserSession(req);
    const userId = session.user.id;
    await mediaAccess(userId);
    const input = requests.safeParse(await req.json());
    if (!input.success) throw new LinkError("Check your selection, workspace and series settings.");
    return Response.json(await execute(userId, input.data), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof LinkError) return Response.json({ error: error.message }, { status: error.status });
    return handleApiError(error, req);
  }
}
