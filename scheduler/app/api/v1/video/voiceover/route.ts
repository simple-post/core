import { type NextRequest, NextResponse } from "next/server";

import { speechSchema } from "@simple-post/video-core";

import { hasAllowedOrigin } from "@/lib/middleware/origin";
import { videoPayer } from "@/lib/photo-video/browser-access";
import { generateVideoVoiceover, videoVoiceoverAccess } from "@/lib/photo-video/voiceover";
import { BadRequestError, ForbiddenError, handleApiError } from "@/lib/utils/errors";

const privateHeaders = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  try {
    const payer = await videoPayer(request);
    return NextResponse.json(await videoVoiceoverAccess(payer), { headers: privateHeaders });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!hasAllowedOrigin(request)) throw new ForbiddenError();
    const payer = await videoPayer(request);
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
    const { wav } = await generateVideoVoiceover(payer, speech.data);
    return new Response(new Uint8Array(wav), { headers: { ...privateHeaders, "Content-Type": "audio/wav" } });
  } catch (error) {
    return handleApiError(error, request);
  }
}
