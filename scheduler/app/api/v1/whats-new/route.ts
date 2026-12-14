import { type NextRequest, NextResponse } from "next/server";

import * as z from "zod";

import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";
import { RELEASE_NOTE_SURFACES } from "@/lib/whats-new/release-notes";
import { getWhatsNew } from "@/lib/whats-new/store";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  surface: z.enum(RELEASE_NOTE_SURFACES).exclude(["agent"]).default("web"),
  appVersion: z
    .string()
    .regex(/^\d+(\.\d+){0,2}$/)
    .optional(),
  since: z.iso.datetime({ offset: true }).optional(),
  unseen: z.enum(["1", "true"]).optional(),
});

/** Release notes for the web app or a native client, newest first, with the reader's unseen count. */
export async function GET(req: NextRequest) {
  try {
    const session = await requireBrowserSession(req);
    const query = querySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
    const result = await getWhatsNew(session.user.id, {
      surface: query.surface,
      appVersion: query.appVersion,
      since: query.since ? new Date(query.since) : undefined,
      locale: localeFromRequestHeaders(req.headers),
    });
    return NextResponse.json(
      query.unseen ? { ...result, entries: result.entries.filter((entry) => entry.unseen) } : result,
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
