import { type NextRequest, NextResponse } from "next/server";

import { recordFunnelEvent } from "@/lib/analytics/events";
import { appSettings } from "@/lib/config/runtime";
import { hasAllowedOrigin } from "@/lib/middleware/origin";
import { videoPayer } from "@/lib/photo-video/browser-access";
import { ForbiddenError, handleApiError } from "@/lib/utils/errors";

const types = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const maximumBytes = 16 * 1024 * 1024;

export async function POST(request: NextRequest) {
  try {
    if (!hasAllowedOrigin(request)) throw new ForbiddenError();
    const payer = await videoPayer(request);
    await recordFunnelEvent(payer, "usage_recorded", {
      planAtTime: true,
      properties: { resource: "depth_attempt", used: 1 },
    });
    const endpoint = appSettings.VIDEO_DEPTH_URL;
    const token = appSettings.VIDEO_DEPTH_TOKEN;
    if (!endpoint || !token)
      return NextResponse.json({ error: "Parallax is unavailable. You can still use pan and zoom." }, { status: 503 });
    const type = request.headers.get("content-type") ?? "";
    if (!request.body || !types.has(type))
      return NextResponse.json({ error: "Choose a JPEG, PNG, WebP or AVIF photo." }, { status: 415 });
    if (Number(request.headers.get("content-length")) > maximumBytes)
      return NextResponse.json({ error: "Photos for parallax must be under 16 MiB." }, { status: 413 });

    const lama = request.nextUrl.searchParams.get("lama") === "1";
    const options: RequestInit & { duplex: "half" } = {
      method: "POST",
      body: request.body,
      headers: { authorization: `Bearer ${token}`, "content-type": type },
      duplex: "half",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(lama ? 180_000 : 30_000)]),
    };
    const result = await fetch(new URL(lama ? "/v1/layers" : "/v1/depth", endpoint), options).catch(() => undefined);
    if (!result?.ok || result.headers.get("content-type") !== "image/png") {
      const status = result && [413, 415, 422, 429].includes(result.status) ? result.status : 503;
      return NextResponse.json(
        {
          error:
            status === 429 ? "The depth worker is busy. Try again shortly." : "Could not prepare depth for this photo.",
        },
        { status, headers: status === 429 ? { "Retry-After": "1" } : undefined },
      );
    }
    return new Response(result.body, {
      headers: { "Content-Type": "image/png", "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}
