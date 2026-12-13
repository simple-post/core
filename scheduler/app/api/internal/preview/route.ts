import type { NextRequest } from "next/server";

import { requireBrowserSession } from "@/lib/middleware/auth";
import { hasAllowedOrigin } from "@/lib/middleware/origin";
import { receipt, receivePreview } from "@/lib/preview/receipts";

// Bound anonymous writes per process. No content or browser token in logs or responses.
let resetAt = 0;
let remaining = 0;
export async function POST(request: NextRequest) {
  if (!hasAllowedOrigin(request) || request.headers.get("sec-fetch-site") !== "same-origin")
    return new Response(null, { status: 403 });
  if (!(Number(request.headers.get("content-length")) <= 512) || !request.headers.has("content-length"))
    return new Response(null, { status: 413 });
  const parsed = receipt.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const anonymous = parsed.data.step === "saved" || parsed.data.step === "failed";
  if (anonymous) {
    if (Date.now() >= resetAt) {
      resetAt = Date.now() + 60_000;
      remaining = 120;
    }
    if (--remaining < 0) return new Response(null, { status: 429 });
  }
  const session = anonymous ? null : await requireBrowserSession(request).catch(() => null);
  if (!anonymous && !session) return new Response(null, { status: 401 });
  await receivePreview(parsed.data, session?.user.id ?? null);
  return new Response(null, { status: 204 });
}
