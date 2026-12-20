import { createHash, timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { z } from "zod";

import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { allowsPlatform, allowedPlatforms } from "@/lib/import-external";
import { MONTH, saveNativePosts } from "@/lib/native-posts/import";
import { getNativeScanPolicy } from "@/lib/native-posts/policy";
import { prisma } from "@/lib/prisma";

const message = z.object({
  message_id: z.number().int().positive(),
  date: z.number().int().positive().max(4_294_967_295),
  edit_date: z.number().int().positive().max(4_294_967_295).optional(),
  chat: z.object({ id: z.number().int(), type: z.string(), username: z.string().optional() }),
  text: z.string().optional(),
  caption: z.string().optional(),
  photo: z.array(z.unknown()).optional(),
  video: z.unknown().optional(),
  audio: z.unknown().optional(),
  document: z.unknown().optional(),
  animation: z.unknown().optional(),
  voice: z.unknown().optional(),
  sticker: z.unknown().optional(),
  video_note: z.unknown().optional(),
  location: z.unknown().optional(),
  contact: z.unknown().optional(),
  venue: z.unknown().optional(),
  paid_media: z.unknown().optional(),
  dice: z.unknown().optional(),
  poll: z.object({ question: z.string() }).optional(),
});
const update = z.object({ channel_post: message.optional(), edited_channel_post: message.optional() });

async function readUpdate(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 256 * 1024) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const result = update.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await params;
  const secret = request.headers.get("x-telegram-bot-api-secret-token");
  if (!secret || secret.length > 256) return new NextResponse(null, { status: 403 });
  const state = await prisma.nativePostImport.findUnique({
    where: { accountId },
    select: {
      secretHash: true,
      enabledAt: true,
      account: { select: { platform: true, userId: true, workspaceId: true, platformAccountId: true } },
    },
  });
  if (
    state?.account.platform !== "telegram" ||
    !state.secretHash ||
    !state.enabledAt ||
    !timingSafeEqual(createHash("sha256").update(secret).digest(), Buffer.from(state.secretHash, "hex"))
  )
    return new NextResponse(null, { status: 403 });
  const data = await readUpdate(request);
  if (!data) return new NextResponse(null, { status: 400 });
  const item = data.channel_post ?? data.edited_channel_post;
  if (!item || item.chat.type !== "channel" || String(item.chat.id) !== state.account.platformAccountId)
    return new NextResponse(null, { status: 204 });
  const date = new Date(item.date * 1000);
  // Telegram timestamps have one-second precision. Never import pre-subscription edits or service events.
  const body = item.text ?? item.caption ?? item.poll?.question;
  if (
    !Number.isFinite(date.getTime()) ||
    date.getTime() < Math.max(Date.now() - MONTH, Math.floor(state.enabledAt.getTime() / 1000) * 1000) ||
    date.getTime() > Date.now() + 5000 ||
    (body === undefined &&
      ![
        item.photo,
        item.video,
        item.audio,
        item.document,
        item.animation,
        item.voice,
        item.sticker,
        item.video_note,
        item.location,
        item.contact,
        item.venue,
        item.paid_media,
        item.dice,
      ].some(Boolean))
  )
    return new NextResponse(null, { status: 204 });
  const { userId, workspaceId } = state.account;
  if (!(await allowsPlatform(allowedPlatforms, userId, "telegram"))) return new Response(null, { status: 204 });
  const { automaticHours } = await getNativeScanPolicy(userId);
  if (automaticHours !== null) {
    await prisma.$transaction(async (tx) => {
      await lockUserForQuota(tx, userId);
      const active = await tx.nativePostImport.findFirst({
        where: { accountId, secretHash: state.secretHash, account: { userId, workspaceId } },
        select: { accountId: true },
      });
      if (!active) return;
      const editedAt = item.edit_date ? new Date(item.edit_date * 1000) : undefined;
      const id = String(item.message_id);
      const url = item.chat.username
        ? `https://t.me/${encodeURIComponent(item.chat.username)}/${id}`
        : `https://t.me/c/${String(item.chat.id).slice(4)}/${id}`;
      const imported = await saveNativePosts(tx, userId, accountId, "telegram", [
        {
          id,
          body: body ?? "",
          publishedAt: date.toISOString(),
          url,
          ...(editedAt && { editedAt: editedAt.toISOString() }),
        },
      ]);
      if (!imported && editedAt)
        await tx.post.updateMany({
          where: { userId, importedNativeAccountId: accountId, importedNativeId: id, updatedAt: { lt: editedAt } },
          data: { message: body ?? "", updatedAt: editedAt },
        });
    });
  }
  return new NextResponse(null, { status: 204 });
}
