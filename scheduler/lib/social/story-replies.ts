import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { hasPlatformFeature } from "@/lib/feature-platforms";
import { getPlatformOAuthConfig } from "@/lib/oauth/config";
import { prisma } from "@/lib/prisma";
import { decryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { BadRequestError } from "@/lib/utils/errors";

const day = 86_400_000;
export function storiesEnabled() {
  return Boolean(process.env.INSTAGRAM_STORY_VERIFY_TOKEN);
}
export function validSignature(raw: Buffer, signature: string, secret?: string) {
  if (!secret || !/^sha256=[a-f0-9]{64}$/u.test(signature)) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(raw).digest(), Buffer.from(signature.slice(7), "hex"));
}
const id = z.string().regex(/^\d{1,40}$/u);
const storyEvent = z.object({
  sender: z.object({ id }),
  recipient: z.object({ id }),
  timestamp: z.number().int().positive(),
  message: z.object({
    mid: z.string().min(1).max(900),
    text: z.string().trim().min(1).max(5000),
    is_echo: z.literal(false).optional(),
    is_deleted: z.literal(false).optional(),
    is_self: z.literal(false).optional(),
    reply_to: z.object({ story: z.object({ id }) }),
  }),
});
export function parseStoryEvent(value: unknown, now = Date.now()) {
  const result = storyEvent.safeParse(value);
  if (!result.success) return;
  const { sender, recipient, timestamp, message } = result.data;
  if (sender.id === recipient.id || timestamp > now + 60_000 || timestamp <= now - day) return;
  return {
    sender: sender.id,
    recipient: recipient.id,
    story: message.reply_to.story.id,
    mid: message.mid,
    body: message.text,
    eventAt: new Date(timestamp),
  };
}

export async function receiveStories(raw: Buffer, signature: string) {
  const direct = validSignature(raw, signature, getPlatformOAuthConfig("instagram")?.clientSecret);
  const page = validSignature(raw, signature, getPlatformOAuthConfig("facebook")?.clientSecret);
  if (!storiesEnabled() || (!direct && !page)) return 403;
  const parsed = z
    .object({
      object: z.literal("instagram"),
      entry: z.array(z.object({ messaging: z.array(z.unknown()).optional() })),
    })
    .safeParse(JSON.parse(raw.toString("utf8")));
  if (!parsed.success) return 200;
  for (const entry of parsed.data.entry)
    for (const value of entry.messaging ?? []) {
      const event = parseStoryEvent(value);
      if (!event) continue;
      const accounts = await prisma.connectedAccount.findMany({
        where: { platform: "instagram", platformAccountId: event.recipient },
        select: { id: true, scope: true, userId: true, tokenMetadata: true },
      });
      for (const account of accounts) {
        const viaPage = usesInstagramFacebookLogin(decryptTokenMetadata(account.tokenMetadata));
        if (
          !(viaPage ? page : direct) ||
          !account.scope
            ?.split(/[,\s]+/u)
            .includes(viaPage ? "instagram_manage_messages" : "instagram_business_manage_messages")
        )
          continue;
        if (!(await hasPlatformFeature(account.userId, "SOCIAL_INBOX", "instagram"))) continue;
        // Resolve against the exact connection and the Story placement, never a caption or sender.
        const post = await prisma.post.findFirst({
          where: {
            userId: account.userId,
            accounts: { some: { id: account.id } },
            OR: [
              {
                accountResults: {
                  path: [account.id, "placementResults"],
                  array_contains: [{ placement: "story", success: true, postId: event.story }],
                },
              },
              {
                AND: [
                  { accountResults: { path: [account.id, "postId"], equals: event.story } },
                  { accountOptions: { path: [account.id, "placement"], equals: "story" } },
                ],
              },
            ],
          },
          select: { id: true },
        });
        if (!post) continue;
        const nativeId = "story:" + event.mid;
        await prisma.socialActivityItem.upsert({
          where: { accountId_nativeId: { accountId: account.id, nativeId } },
          update: {},
          create: {
            userId: account.userId,
            accountId: account.id,
            platform: "instagram",
            postId: post.id,
            kind: "story_reply",
            nativeId,
            nativePostId: event.story,
            body: event.body,
            providerData: { recipient: event.sender },
            createdAtNative: event.eventAt,
            eventAt: event.eventAt,
            canReply: true,
          },
        });
      }
    }
  return 200;
}
export function storyOpen(eventAt: Date) {
  return storiesEnabled() && Date.now() < eventAt.getTime() + day;
}
export function checkStoryReply(eventAt: Date, text: string) {
  if (!storyOpen(eventAt)) throw new BadRequestError("The Instagram reply window is closed.");
  if (text.length > 1000) throw new BadRequestError("Use up to 1,000 characters for a private reply.");
}
function graph(viaPage: boolean, profile: string) {
  return viaPage ? "https://graph.facebook.com/v25.0/me" : "https://graph.instagram.com/v25.0/" + id.parse(profile);
}
export async function subscribeStories(profile: string, token: string, viaPage: boolean) {
  if (!storiesEnabled()) return;
  const url = graph(viaPage, profile) + "/subscribed_apps";
  const headers = { Authorization: "Bearer " + token };
  const current = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!current.ok) throw new BadRequestError("Could not check Instagram webhook subscriptions.");
  const apps = z
    .object({ data: z.array(z.object({ id: z.string(), subscribed_fields: z.array(z.string()).optional() })) })
    .parse(await current.json());
  const client = getPlatformOAuthConfig(viaPage ? "facebook" : "instagram")?.clientId;
  const fields = new Set(apps.data.find((app) => app.id === client)?.subscribed_fields);
  if (fields.has("messages")) return;
  fields.add("messages");
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: new URLSearchParams({ subscribed_fields: [...fields].join(",") }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok || !result.success) throw new BadRequestError("Could not subscribe to Instagram Story replies.");
}
export async function sendStoryReply(
  account: { platformAccountId: string; tokenMetadata?: unknown; accessToken: string; scope?: string | null },
  recipient: unknown,
  body: string,
) {
  const page = usesInstagramFacebookLogin(account.tokenMetadata);
  if (
    !account.scope?.split(/[,\s]+/u).includes(page ? "instagram_manage_messages" : "instagram_business_manage_messages")
  )
    throw new BadRequestError("Reconnect Instagram to reply privately.");
  const response = await fetch(graph(page, account.platformAccountId) + "/messages", {
    method: "POST",
    headers: { Authorization: "Bearer " + account.accessToken, "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: id.parse(recipient) }, message: { text: body } }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("Check Instagram for delivery.");
  const result = z.object({ message_id: z.string().min(1) }).parse(await response.json());
  return { ok: true as const, data: { nativeId: result.message_id, nativeUrl: undefined } };
}
