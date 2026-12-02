import { z } from "zod";

import { assertPlanFeature } from "@/lib/billing/subscriptions";
import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import { createServerCopy } from "@/lib/i18n/server";
import { browseLibrary, importAsset, importComposerHandoff } from "@/lib/partner/library";
import { ownOrigin } from "@/lib/partner/local";
import { LinkError, pilot } from "@/lib/partner/protocol";
import { sessionFor } from "@/lib/partner/session";
async function handle(req: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    const session = await sessionFor(new Headers(req.headers));
    if (!session || !pilot(session.user)) return new Response(null, { status: 404 });
    await assertPlanFeature(session.user.id, "apiAccess", { action: "partner_library" });
    if (req.method === "POST") {
      if (req.headers.get("origin") !== ownOrigin()) return new Response(null, { status: 403 });
      const body = z
        .object({ id: z.string().min(1).max(128), kind: z.enum(["asset", "composer-handoff"]).default("asset") })
        .parse(await req.json());
      if (body.kind === "composer-handoff")
        return Response.json(await importComposerHandoff(session.user.id, body.id), { headers });
      return Response.json(await importAsset(session.user.id, body.id), { headers });
    }
    const params = new URL(req.url).searchParams;
    return Response.json(
      await browseLibrary(
        session.user.id,
        z.enum(["assets", "galleries", "gallery-media"]).parse(params.get("kind") || "assets"),
        Object.fromEntries(params),
      ),
      { headers },
    );
  } catch (error) {
    const copy = createServerCopy(localeFromRequestHeaders(req.headers));
    return Response.json(
      { error: error instanceof LinkError ? copy(error.message) : copy("Library request failed.") },
      { status: error instanceof LinkError ? error.status : error instanceof z.ZodError ? 400 : 403, headers },
    );
  }
}
export const GET = handle;
export const POST = handle;
