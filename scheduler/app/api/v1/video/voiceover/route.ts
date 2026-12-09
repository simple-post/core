import { type NextRequest, NextResponse } from "next/server";

import { Feature } from "@prisma/client";
import { speechSchema } from "@simple-post/video-core";

import { hasFeature } from "@/lib/features";
import { requireAuth } from "@/lib/middleware/auth";
import { hasAllowedOrigin } from "@/lib/middleware/origin";
import { generateVideoVoiceover, videoVoiceoverAccess } from "@/lib/photo-video/voiceover";
import { BadRequestError, ForbiddenError, handleApiError } from "@/lib/utils/errors";

const privateHeaders = { "Cache-Control": "private, no-store" };

async function editorUser(request: NextRequest) {
  const { user } = await requireAuth(request);
  if (!(await hasFeature(user.id, Feature.VIDEO_EDITOR))) throw new ForbiddenError();
  return user;
}

export async function GET(request: NextRequest) {
  try {
    const user = await editorUser(request);
    return NextResponse.json(await videoVoiceoverAccess(user.id), { headers: privateHeaders });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!hasAllowedOrigin(request)) throw new ForbiddenError();
    const user = await editorUser(request);
    let received = 0;
    const body = request.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, stream) {
          received += chunk.byteLength;
          if (received > 16_384) stream.error(new Error("Voiceover script is too large."));
          else stream.enqueue(chunk);
        },
      }),
    );
    const speech = speechSchema.safeParse(await new Response(body).json().catch(() => null));
    if (!speech.success)
      throw new BadRequestError("Use a script of up to 2,000 characters and choose a supported voice.");
    const { wav } = await generateVideoVoiceover(user.id, speech.data);
    return new Response(new Uint8Array(wav), { headers: { ...privateHeaders, "Content-Type": "audio/wav" } });
  } catch (error) {
    return handleApiError(error, request);
  }
}
