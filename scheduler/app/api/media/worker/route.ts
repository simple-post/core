import { hostedConfig } from "../../../../hosted-config/runtime";
import { createHmac, timingSafeEqual } from "node:crypto";

import { mediaAccess } from "@/lib/media-library/service";
import { prisma } from "@/lib/prisma";

// A Photo worker can check one opaque owner before spending AI allowance.
// This proof is deliberately distinct from commands sent in the other direction.
export async function GET(req: Request) {
  const secret = hostedConfig.POST_MEDIA_SECRET;
  const owner = req.headers.get("x-media-owner") ?? "";
  const time = req.headers.get("x-media-time") ?? "";
  const signature = req.headers.get("x-media-signature") ?? "";
  const deny = () => new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  if (
    !secret ||
    secret.length < 32 ||
    !/^post_[0-9a-f]{40}$/.test(owner) ||
    !/^\d{13}$/.test(time) ||
    Math.abs(Date.now() - Number(time)) > 60_000 ||
    !/^[0-9a-f]{64}$/.test(signature)
  )
    return deny();
  const proof = createHmac("sha256", secret)
    .update("simplepost/worker/v1/" + owner + "/" + time)
    .digest();
  if (!timingSafeEqual(proof, Buffer.from(signature, "hex"))) return deny();
  const user = await prisma.user.findUnique({
    where: { mediaOwnerId: owner, deletionRequest: null },
    select: { id: true },
  });
  if (!user) return deny();
  try {
    const tier = await mediaAccess(user.id);
    return Response.json({ tier }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return deny();
  }
}
