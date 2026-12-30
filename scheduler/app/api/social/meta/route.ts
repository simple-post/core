import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { appSettings } from "@/lib/config/runtime";
import { hasEngagement } from "@/lib/engagement";
import { hasPlatformFeature } from "@/lib/feature-platforms";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { refreshedAccount, safeNativeUrl } from "@/lib/social/activity";
import { changeComment, instagramProfile, UnconfirmedCommentError } from "@/lib/social/meta-graph";
import { hasInboxScopes } from "@/lib/social/permissions";
import { eraseStory, subscribe } from "@/lib/social/story-replies";
import { BadRequestError, ConflictError, ForbiddenError, handleApiError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

const key = z.string().min(1).max(128);
const text = z.string().trim().min(1).max(5000);
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("getRule"), itemId: key }),
  z.object({ action: z.literal("clearRule"), itemId: key }),
  z.object({
    action: z.literal("setRule"),
    itemId: key,
    keyword: z.string().trim().min(2).max(80),
    body: z.string().trim().min(1).max(500),
  }),
  z.object({ action: z.literal("profile"), username: z.string().regex(/^[a-zA-Z0-9._]{1,30}$/u) }),
  z.object({ action: z.literal("posts") }),
  z.object({ action: z.literal("eraseStory"), itemId: key }),
  z.object({ action: z.literal("create"), postId: key, body: text, key: z.string().uuid() }),
  z.object({ action: z.enum(["hide", "restore", "remove"]), itemId: key }),
  z.object({ action: z.enum(["edit", "delete"]), kind: z.enum(["comment", "reply"]), id: key, body: text.optional() }),
]);
const uncertain = "Check the original post before trying again.";
const noStore = { headers: { "Cache-Control": "private, no-store" } };
export async function POST(req: NextRequest) {
  try {
    if (
      !req.headers.get("content-type")?.startsWith("application/json") ||
      req.headers.get("sec-fetch-site") === "cross-site"
    )
      throw new ForbiddenError();
    const { user } = await requireBrowserSession(req);
    const payload = await req.json().catch(() => null);
    const input = command.parse(payload);
    const accountId = key.parse(payload.accountId);
    const { userId, workspaceId } = await workspaceConnections(
      user.id,
      req.nextUrl.searchParams.get("workspace"),
      true,
    );
    const owner = { id: accountId, userId, workspaceId };
    const platform = input.action === "profile" || "itemId" in input ? "instagram" : "facebook";
    const stored = await prisma.connectedAccount.findFirst({ where: { ...owner, platform }, select: { scope: true } });
    if (input.action === "profile") {
      if (
        !stored ||
        !(await hasPlatformFeature(userId, "POST_ANALYTICS", "instagram")) ||
        !(await hasEngagement("instagram", userId, user.id))
      )
        throw new NotFoundError();
      await assertActiveSubscription(userId, { action: "post_analytics" });
      const account = await refreshedAccount(userId, accountId, workspaceId);
      if (
        !usesInstagramFacebookLogin(account.tokenMetadata) ||
        !hasInboxScopes(account.scope, ["instagram_manage_insights", "instagram_basic", "pages_read_engagement"])
      )
        throw new BadRequestError("Reconnect Instagram via Facebook Login with insights access.");
      return NextResponse.json(
        await instagramProfile(account.platformAccountId, account.accessToken, input.username),
        noStore,
      );
    }
    if (!stored || !(await hasPlatformFeature(userId, "SOCIAL_INBOX", platform))) throw new NotFoundError();
    await assertActiveSubscription(userId, { action: "social_inbox" });
    if (input.action === "eraseStory") {
      if (!(await hasEngagement("instagram", userId, user.id))) throw new NotFoundError();
      await prisma.$transaction((tx) => eraseStory(tx, userId, accountId, input.itemId));
      return NextResponse.json({ ok: true }, noStore);
    }
    if (
      !hasInboxScopes(
        stored.scope,
        platform === "instagram" ? ["instagram_business_manage_comments"] : ["pages_manage_engagement"],
      )
    )
      throw new BadRequestError("Reconnect to grant comment access.");
    if (input.action === "getRule" || input.action === "setRule" || input.action === "clearRule") {
      const source = await prisma.socialActivityItem.findFirst({
        where: {
          id: input.itemId,
          userId,
          accountId,
          platform: "instagram",
          kind: "comment",
          post: { userId, accounts: { some: owner } },
        },
        select: { postId: true, nativePostId: true, post: { select: { accountResults: true } } },
      });
      if (!source?.postId || destination(source.post?.accountResults, accountId)?.postId !== source.nativePostId)
        throw new NotFoundError();
      const scope = { postId: source.postId, accountId };
      if (input.action === "clearRule") {
        await prisma.instagramReplyRule.deleteMany({ where: scope });
        return NextResponse.json({ ok: true }, noStore);
      }
      if (
        !appSettings.INSTAGRAM_WEBHOOK_VERIFY_TOKEN ||
        !stored.scope?.split(/[,\s]+/u).includes("instagram_business_manage_comments") ||
        !(await hasEngagement("instagram", userId, user.id))
      )
        throw new NotFoundError();
      if (input.action === "getRule") {
        const rule = await prisma.instagramReplyRule.findFirst({
          where: { ...scope, expiresAt: { gt: new Date() } },
          select: { keyword: true, body: true },
        });
        return NextResponse.json({ rule }, noStore);
      }
      const account = await refreshedAccount(userId, accountId, workspaceId);
      if (
        usesInstagramFacebookLogin(account.tokenMetadata) ||
        account.platform !== "instagram" ||
        !(await subscribe(account.platformAccountId, account.accessToken, false, "comments"))
      )
        throw new BadRequestError("Check comment permissions and reconnect the account.");
      const data = {
        ...scope,
        keyword: input.keyword,
        body: input.body,
        mediaId: source.nativePostId,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 86_400_000),
      };
      await prisma.instagramReplyRule.deleteMany({ where: { ...scope, expiresAt: { lte: new Date() } } });
      const saved = await prisma.instagramReplyRule.createMany({ data: [data], skipDuplicates: true });
      if (!saved.count) throw new ConflictError("Check the original post before trying again.");
      return NextResponse.json({ ok: true }, noStore);
    }
    const where = {
      userId,
      accounts: { some: owner },
      status: { in: ["published", "failed"] },
      accountResults: { path: [accountId, "success"], equals: true },
    };
    if (input.action === "posts") {
      const posts = await prisma.post.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 30,
        select: {
          id: true,
          message: true,
          accountResults: true,
          accountOverrides: true,
          publishedAt: true,
          pageComments: {
            where: { accountId, status: { not: "deleted" } },
            orderBy: { createdAt: "desc" },
            take: 25,
            select: { id: true, body: true, status: true, createdAt: true },
          },
        },
      });
      return NextResponse.json(
        posts.flatMap((p) => {
          const result = destination(p.accountResults, accountId);
          if (!result) return [];
          const override = z.record(z.string(), z.unknown()).safeParse(p.accountOverrides);
          const custom = z
            .object({ message: z.string(), enabled: z.boolean().optional() })
            .safeParse(override.data?.[accountId]);
          return [
            {
              id: p.id,
              message: custom.success && custom.data.enabled !== false ? custom.data.message : p.message,
              publishedAt: p.publishedAt,
              url: safeNativeUrl(result.postUrl ?? undefined),
              comments: p.pageComments,
            },
          ];
        }),
        noStore,
      );
    }
    const account = await refreshedAccount(userId, accountId, workspaceId);
    if (account.platform !== platform) throw new NotFoundError();
    const token = account.accessToken;
    if ("itemId" in input) {
      const item = await prisma.socialActivityItem.findFirst({
        where: {
          id: input.itemId,
          userId,
          accountId,
          platform,
          kind: { in: ["comment", "reply"] },
          isOwnActivity: false,
          post: { userId, accounts: { some: owner } },
        },
      });
      if (!item || item.moderation === "deleted") throw new NotFoundError();
      const action = input.action === "remove" ? "delete" : input.action;
      const login = usesInstagramFacebookLogin(account.tokenMetadata) ? "instagram-page" : "instagram";
      await changeComment(login, token, item.nativeId, action);
      await prisma.socialActivityItem.updateMany({
        where: { id: item.id, accountId, userId, OR: [{ moderation: null }, { moderation: "hidden" }] },
        data: {
          moderation: action === "delete" ? "deleted" : action === "hide" ? "hidden" : null,
          ...(action === "delete" && { body: "", canReply: false, canLike: false }),
        },
      });
    } else if (input.action === "create") {
      const post = await prisma.post.findFirst({
        where: { ...where, id: input.postId },
        select: { accountResults: true },
      });
      const result = destination(post?.accountResults, accountId);
      if (!result) throw new NotFoundError();
      // Reserve once before contacting Meta. Never resend when the first outcome is unknown.
      const data = { accountId, postId: input.postId, body: input.body, key: input.key };
      const reserved = await prisma.pageComment.createMany({ data: [data], skipDuplicates: true });
      const unique = { accountId_key: { accountId, key: input.key } };
      if (!reserved.count) {
        const old = await prisma.pageComment.findUnique({ where: unique });
        if (old?.status === "sent" && old.postId === data.postId && old.body === data.body)
          return NextResponse.json({ ok: true }, noStore);
        throw new ConflictError(uncertain);
      }
      try {
        const nativeId = await changeComment("facebook", token, result.postId, "create", input.body);
        await prisma.pageComment.update({ where: unique, data: { nativeId, status: "sent" } });
      } catch (error) {
        await prisma.pageComment.update({
          where: unique,
          data: { status: error instanceof BadRequestError ? "failed" : "uncertain" },
        });
        throw error;
      }
    } else if ("kind" in input) {
      if (input.action === "edit" && !input.body) throw new BadRequestError("Invalid Page comment.");
      const reply = input.kind === "reply";
      const filter = { id: input.id, accountId, status: "sent" };
      const row = reply
        ? await prisma.socialActivityReply.findFirst({
            where: {
              ...filter,
              userId,
              activityItem: { platform: "facebook", kind: { in: ["comment", "reply"] }, postId: { not: null } },
            },
          })
        : await prisma.pageComment.findFirst({ where: filter });
      const id = row && ("nativeReplyId" in row ? row.nativeReplyId : row.nativeId);
      if (!id) throw new NotFoundError();
      await changeComment("facebook", token, id, input.action, input.body);
      const update = input.action === "edit" ? { body: input.body } : { status: "deleted", body: "" };
      await (reply
        ? prisma.socialActivityReply.update({ where: filter, data: update })
        : prisma.pageComment.update({ where: filter, data: update }));
    }
    return NextResponse.json({ ok: true }, noStore);
  } catch (error) {
    if (error instanceof UnconfirmedCommentError) return handleApiError(new BadRequestError(uncertain), req);
    return handleApiError(error, req);
  }
}
function destination(value: unknown, accountId: string) {
  const map = z.record(z.string(), z.unknown()).safeParse(value);
  return z
    .object({ success: z.literal(true), postId: z.string().regex(/^\d+(?:_\d+)?$/u), postUrl: z.string().nullish() })
    .safeParse(map.data?.[accountId]).data;
}
