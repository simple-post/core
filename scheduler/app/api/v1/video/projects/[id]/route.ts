import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { requireBrowserSession } from "@/lib/middleware/auth";
import { hasPhotoVideoAccess } from "@/lib/photo-video/access";
import { photoVideoAttachment } from "@/lib/photo-video/service";
import { handleApiError, NotFoundError } from "@/lib/utils/errors";

const paramsSchema = z.object({
  id: z.uuid(),
  revision: z
    .string()
    .regex(/^[0-9]{1,10}$/)
    .transform(Number),
});

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await requireBrowserSession(request);
    if (!(await hasPhotoVideoAccess(user.id))) throw new NotFoundError();
    const { id, revision } = paramsSchema.parse({
      ...(await context.params),
      revision: request.nextUrl.searchParams.get("revision") ?? undefined,
    });
    const media = await photoVideoAttachment(user.id, id, revision);
    return NextResponse.json({ media }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, request);
  }
}
