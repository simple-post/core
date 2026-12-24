import { createHmac, timingSafeEqual } from "node:crypto";

import { appSettings } from "@/lib/config/runtime";
import { receiveTelegramMention } from "@/lib/social/activity";

export async function POST(request: Request, { params }: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await params;
  const secret = appSettings.TELEGRAM_MENTION_WEBHOOK_SECRET;
  const supplied = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!secret || !/^[a-zA-Z0-9_-]{1,100}$/u.test(accountId) || !/^[a-f0-9]{64}$/u.test(supplied))
    return new Response(null, { status: 403 });
  const expected = createHmac("sha256", secret)
    .update("telegram-mentions:" + accountId)
    .digest("hex");
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))) return new Response(null, { status: 403 });
  let update;
  try {
    update = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  await receiveTelegramMention(accountId, update);
  return new Response(null, { status: 200 });
}
