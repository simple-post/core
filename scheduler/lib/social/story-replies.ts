import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { Prisma } from "@prisma/client";
import { z } from "zod";

import { getVerifiedInstagramProfileIds, usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { hasEngagement } from "@/lib/engagement";
import { hasPlatformFeature } from "@/lib/feature-platforms";
import { authLogger } from "@/lib/logger";
import { getPlatformOAuthConfig } from "@/lib/oauth/config";
import { readMetaError } from "@/lib/oauth/meta-error";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets, decryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { storiesEnabled } from "@/lib/social/permissions";
import { BadRequestError, NotFoundError } from "@/lib/utils/errors";

const day = 86_400_000;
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
    is_self_reply: z.literal(false).optional(),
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

/** Instagram Login and Facebook Login sign their webhooks with different app secrets. */
export function webhookApps(raw: Buffer, signature: string) {
  return {
    direct: validSignature(raw, signature, getPlatformOAuthConfig("instagram")?.clientSecret),
    page: validSignature(raw, signature, getPlatformOAuthConfig("facebook")?.clientSecret),
  };
}

async function storyAccess(userId: string) {
  return (await hasPlatformFeature(userId, "SOCIAL_INBOX", "instagram")) && (await hasEngagement("instagram", userId));
}

const messageChange = z.object({ field: z.literal("messages"), value: z.unknown() });
const entrySchema = z.object({
  messaging: z.array(z.unknown()).catch([]),
  changes: z.array(z.unknown()).catch([]),
});

function* messages(entries: unknown[]) {
  for (const raw of entries) {
    const entry = entrySchema.safeParse(raw);
    if (!entry.success) continue;
    yield* entry.data.messaging;
    for (const change of entry.data.changes) {
      const parsed = messageChange.safeParse(change);
      if (parsed.success) yield parsed.data.value;
    }
  }
}

const unsend = z.object({
  sender: z.object({ id }),
  recipient: z.object({ id }),
  message: z.object({ mid: z.string().min(1).max(900), is_deleted: z.literal(true) }),
});
function deletionKey(viaPage: boolean, sender: string, recipient: string, mid: string) {
  return createHash("sha256")
    .update(JSON.stringify([viaPage, sender, recipient, mid]))
    .digest("hex");
}

// Keep the unique activity key so a repeated delivery cannot resurrect a removed message.
export async function eraseStory(tx: Prisma.TransactionClient, userId: string, accountId: string, itemId: string) {
  const result = await tx.socialActivityItem.updateMany({
    where: { id: itemId, userId, accountId, platform: "instagram", kind: "story_reply" },
    data: { moderation: "deleted", body: "", author: Prisma.DbNull, providerData: Prisma.DbNull, canReply: false },
  });
  if (!result.count) throw new NotFoundError();
  await tx.socialActivityReply.deleteMany({ where: { userId, accountId, activityItemId: itemId } });
}

async function forgetMessage(event: z.infer<typeof unsend>, viaPage: boolean) {
  const { sender, recipient, message } = event;
  const digest = deletionKey(viaPage, sender.id, recipient.id, message.mid);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${digest},0))`;
    await tx.instagramUnsend.upsert({
      where: { digest },
      create: { digest, expiresAt: new Date(Date.now() + day + 60_000) },
      update: {},
    });
    const items = await tx.socialActivityItem.findMany({
      where: {
        platform: "instagram",
        kind: "story_reply",
        nativeId: "story:" + message.mid,
        providerData: { path: ["recipient"], equals: sender.id },
      },
      select: {
        id: true,
        accountId: true,
        userId: true,
        providerData: true,
        account: { select: { tokenMetadata: true, platformAccountId: true } },
      },
    });
    for (const item of items) {
      const original = z.object({ viaPage: z.boolean(), owner: id }).safeParse(item.providerData);
      const meta = decryptTokenMetadata(item.account.tokenMetadata);
      if (
        original.success
          ? original.data.viaPage !== viaPage || original.data.owner !== recipient.id
          : usesInstagramFacebookLogin(meta) !== viaPage ||
            ![item.account.platformAccountId, ...getVerifiedInstagramProfileIds(meta)].includes(recipient.id)
      )
        continue;
      await eraseStory(tx, item.userId, item.accountId, item.id);
    }
  });
  await prisma.instagramUnsend.deleteMany({ where: { expiresAt: { lt: new Date() } } });
}

// A blocked or private profile must never prevent message delivery.
async function senderProfile(sender: string, viaPage: boolean, token: string) {
  const host = viaPage ? "graph.facebook.com" : "graph.instagram.com";
  try {
    const response = await fetch("https://" + host + "/v25.0/" + sender + "?fields=username,name", {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(1800),
    });
    if (!response.ok) return;
    const profile = z
      .object({ username: z.string().regex(/^[a-zA-Z0-9._]{1,30}$/u), name: z.string().max(150).nullish() })
      .safeParse(await response.json());
    if (profile.success)
      return { username: profile.data.username, ...(profile.data.name && { name: profile.data.name }) };
  } catch {
    return;
  }
}

export async function receiveStories(payload: unknown, { direct, page }: ReturnType<typeof webhookApps>) {
  if (!direct && !page) return;
  const parsed = z.object({ object: z.literal("instagram"), entry: z.array(z.unknown()) }).safeParse(payload);
  if (!parsed.success) return;
  for (const value of messages(parsed.data.entry)) {
    const deletion = unsend.safeParse(value);
    if (deletion.success) {
      if (page) await forgetMessage(deletion.data, true);
      if (direct) await forgetMessage(deletion.data, false);
      continue;
    }
    if (!storiesEnabled()) continue;
    const event = parseStoryEvent(value);
    if (!event) continue;
    // Webhook IDs can be the native number in the Instagram Story permalink.
    // Compare only the actual provider receipt, never text, sender or a supplied URL.
    const storyUrl = "^https://(www[.])?instagram[.]com/stories/[A-Za-z0-9._]+/" + event.story + "/?([?#].*)?$";
    const receipts = await prisma.$queryRaw<{ accountId: string; postId: string; userId: string }[]>`
        SELECT DISTINCT rel."A" AS "accountId", p.id AS "postId", p."userId"
        FROM "post" p JOIN "_ConnectedAccountToPost" rel ON rel."B" = p.id
        CROSS JOIN LATERAL (SELECT p."accountResults" -> rel."A" AS result) account
        CROSS JOIN LATERAL (
          SELECT placement FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(result->'placementResults') = 'array'
              THEN result->'placementResults' ELSE '[]'::jsonb END
          ) placement WHERE placement->>'placement' = 'story'
          UNION ALL
          SELECT result WHERE p."accountOptions" -> rel."A" ->> 'placement' = 'story'
            AND result->'placementResults' IS NULL
        ) story
        WHERE p."publishedAt" >= ${new Date(event.eventAt.getTime() - 2 * day)}
          AND story.placement->'success' = 'true'::jsonb
          AND (story.placement->>'postId' = ${event.story} OR story.placement->>'postUrl' ~ ${storyUrl})
      `;
    if (receipts.length === 0) {
      authLogger.info({ direct, page }, "Instagram Story reply did not match a published Story.");
      continue;
    }
    const accounts = await prisma.connectedAccount.findMany({
      where: { platform: "instagram", id: { in: receipts.map((r) => r.accountId) } },
      select: {
        id: true,
        scope: true,
        userId: true,
        accessToken: true,
        refreshToken: true,
        tokenMetadata: true,
        platformAccountId: true,
      },
    });
    let stored = 0;
    for (const account of accounts) {
      const metadata = decryptTokenMetadata(account.tokenMetadata);
      if (
        account.platformAccountId !== event.recipient &&
        !getVerifiedInstagramProfileIds(metadata).includes(event.recipient)
      )
        continue;
      const viaPage = usesInstagramFacebookLogin(metadata);
      if (
        !(viaPage ? page : direct) ||
        !account.scope
          ?.split(/[,\s]+/u)
          .includes(viaPage ? "instagram_manage_messages" : "instagram_business_manage_messages")
      )
        continue;
      if (!(await storyAccess(account.userId))) continue;
      const matches = receipts.filter((r) => r.accountId === account.id && r.userId === account.userId);
      if (matches.length !== 1) continue;
      const nativeId = "story:" + event.mid;
      const digest = deletionKey(viaPage, event.sender, event.recipient, event.mid);
      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${digest},0))`;
        if (await tx.instagramUnsend.findUnique({ where: { digest } })) return { count: 0 };
        return tx.socialActivityItem.createMany({
          skipDuplicates: true,
          data: {
            userId: account.userId,
            accountId: account.id,
            platform: "instagram",
            postId: matches[0].postId,
            kind: "story_reply",
            nativeId,
            nativePostId: event.story,
            body: event.body,
            providerData: { recipient: event.sender, viaPage, owner: event.recipient },
            createdAtNative: event.eventAt,
            eventAt: event.eventAt,
            canReply: true,
          },
        });
      });
      if (result.count) {
        const author = await senderProfile(event.sender, viaPage, decryptConnectedAccountSecrets(account).accessToken);
        if (author)
          await prisma.socialActivityItem.updateMany({
            where: { accountId: account.id, nativeId, moderation: null },
            data: { author },
          });
      }
      stored += result.count;
    }
    authLogger.info({ direct, page, stored }, "Processed Instagram Story reply.");
  }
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
export async function subscribeStories(
  profile: string,
  token: string,
  viaPage: boolean,
  userId: string,
  scope?: string | null,
) {
  if (!storiesEnabled()) return;
  const granted = new Set(scope?.split(/[,\s]+/u));
  if (
    viaPage
      ? !granted.has("instagram_manage_messages") || !granted.has("pages_manage_metadata")
      : !granted.has("instagram_business_manage_messages")
  )
    return;
  try {
    if (await storyAccess(userId)) await subscribe(profile, token, viaPage);
  } catch {
    authLogger.warn({ viaPage }, "Instagram Story subscription failed. Reconnect to retry.");
  }
}
export async function subscribe(
  profile: string,
  token: string,
  viaPage: boolean,
  field: "messages" | "comments" = "messages",
) {
  const url = graph(viaPage, profile) + "/subscribed_apps";
  const headers = { Authorization: "Bearer " + token };
  const signal = AbortSignal.timeout(8000);
  const read = (endpoint: string) => fetch(endpoint, { headers, cache: "no-store", redirect: "error", signal });
  let current = await read(url + "?fields=id,subscribed_fields");
  // Some subscribed_apps edges reject subscribed_fields as a projection but
  // include it in their default response. Never replace unknown fields.
  if (current.status === 400) {
    const error = await readMetaError(current);
    if (error?.code !== 100) return logSubscriptionFailure(current.status, viaPage, "read", error);
    current = await read(url);
  }
  if (!current.ok) return logSubscriptionFailure(current.status, viaPage, "read", await readMetaError(current));
  const apps = z
    .object({ data: z.array(z.object({ id: z.string(), subscribed_fields: z.array(z.string()).optional() })) })
    .parse(await current.json());
  // A grant for the other login app cannot establish delivery for this connection.
  const client = getPlatformOAuthConfig(viaPage ? "facebook" : "instagram")?.clientId;
  if (!client) throw new BadRequestError("Missing webhook app configuration.");
  const existing = apps.data.filter((a) => a.id === client);
  if (existing.some((a) => !a.subscribed_fields))
    throw new BadRequestError("Could not verify existing webhook fields.");
  const fields = new Set(existing.flatMap((a) => a.subscribed_fields ?? []));
  // Facebook Login needs the app installed on the linked Page via any Page field.
  // Instagram messages are configured in the app dashboard. The Page field
  // "messages" belongs to Messenger and requires a separate permission.
  if (viaPage ? fields.size > 0 : fields.has(field)) {
    authLogger.info(
      { viaPage, field: viaPage ? "page" : field, installed: true },
      "Confirmed Instagram webhook subscription.",
    );
    return true;
  }
  fields.add(viaPage ? "feed" : field);
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers,
    body: new URLSearchParams({ subscribed_fields: [...fields].join(",") }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return logSubscriptionFailure(response.status, viaPage, "subscribe", await readMetaError(response));
  const result = await response.json();
  if (!result.success) throw new BadRequestError("Could not subscribe to Instagram Story replies.");
  authLogger.info(
    { viaPage, field: viaPage ? "feed" : field, installed: true },
    "Installed Instagram webhook subscription.",
  );
  return true;
}
function logSubscriptionFailure(
  status: number,
  viaPage: boolean,
  phase: "read" | "subscribe",
  error?: { code?: number; subcode?: number },
) {
  authLogger.warn(
    { viaPage, phase, status, code: error?.code, subcode: error?.subcode },
    "Instagram Story subscription failed. Reconnect to retry.",
  );
}
export function validateStoryTarget(
  account: { platformAccountId: string; tokenMetadata?: unknown; accessToken: string; scope?: string | null },
  recipient: unknown,
) {
  const page = usesInstagramFacebookLogin(account.tokenMetadata);
  if (
    !account.scope?.split(/[,\s]+/u).includes(page ? "instagram_manage_messages" : "instagram_business_manage_messages")
  )
    throw new BadRequestError("Reconnect Instagram to reply privately.");
  if (!id.safeParse(recipient).success) throw new BadRequestError("Invalid Instagram reply recipient.");
  return graph(page, account.platformAccountId) + "/messages";
}
export async function sendStoryReply(
  account: Parameters<typeof validateStoryTarget>[0],
  recipient: unknown,
  body: string,
) {
  const response = await fetch(validateStoryTarget(account, recipient), {
    redirect: "error",
    cache: "no-store",
    method: "POST",
    headers: { Authorization: "Bearer " + account.accessToken, "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: id.parse(recipient) }, message: { text: body } }),
    signal: AbortSignal.timeout(12_000),
  });
  if ([400, 401, 403, 404, 422, 429].includes(response.status))
    return {
      ok: false,
      error: {
        code:
          response.status === 429
            ? "rate_limited"
            : response.status === 401
              ? "authentication"
              : response.status === 403
                ? "permission_required"
                : "invalid_request",
        message: "Instagram rejected the reply. Check messaging access and the reply window.",
      },
    } as const;
  if (!response.ok) throw new Error("Check Instagram for delivery.");
  const result = z.object({ message_id: z.string().min(1) }).parse(await response.json());
  return { ok: true as const, data: { nativeId: result.message_id, nativeUrl: undefined } };
}
