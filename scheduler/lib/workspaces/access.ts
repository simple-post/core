import { recordFunnelEvent } from "@/lib/analytics/events";
import { checkTeam } from "@/lib/billing/capacity";
import { pricingEnabled } from "@/lib/billing/plans";
import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { scopedFeaturePlatforms } from "@/lib/feature-platforms";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { calendarMarkerSelect } from "@/lib/threads-schedule-markers";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { YOUTUBE_RESULT_MESSAGE } from "@/lib/youtube/api-access";
import type { AccountResultsMap } from "@/types";

import { workspaceFields, type Actor } from "./contracts";
import { disconnectedDestinations, reachedNoPlatform } from "./delivery-outcome";

import type { Prisma } from "@prisma/client";

export type Tx = Prisma.TransactionClient;
export async function lockWorkspace(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "TeamWorkspace" WHERE id = ${id} FOR UPDATE`;
}
export async function membership(tx: Tx, workspaceId: string, userId: string) {
  const member = await tx.teamMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
  if (!member) throw new NotFoundError(serverMessage("Workspace not found"));
  return member;
}
export function authorize(
  member: { role: string; approver: boolean },
  permission: "editPost" | "edit" | "admin" | "approve",
) {
  const allowed =
    permission === "approve"
      ? member.approver
      : permission === "admin"
        ? member.role === "Admin"
        : (permission === "editPost" && member.approver) || ["Admin", "Editor"].includes(member.role);
  if (!allowed) throw new ForbiddenError(serverMessage("Your workspace permissions do not allow this action"));
}
export async function listWorkspaces(actor: Actor) {
  const [memberships, invites, personal] = await Promise.all([
    prisma.teamMember.findMany({
      where: { userId: actor.id },
      select: {
        role: true,
        workspace: { select: { id: true, name: true, icon: true, color: true, logo: true, creatorId: true } },
      },
      orderBy: { workspace: { name: "asc" } },
    }),
    actor.emailVerified
      ? prisma.teamInvite.findMany({
          where: { email: actor.email.toLowerCase(), expiresAt: { gt: new Date() } },
          include: { workspace: { select: { name: true } } },
        })
      : [],
    prisma.user.findUniqueOrThrow({
      where: { id: actor.id },
      select: { personalWorkspaceName: true, personalWorkspaceColor: true, personalWorkspaceLogo: true },
    }),
  ]);
  return {
    personal: {
      name: personal.personalWorkspaceName,
      color: personal.personalWorkspaceColor,
      logo: personal.personalWorkspaceLogo,
    },
    workspaces: memberships.map(({ workspace: { creatorId, ...workspace }, role }) => ({
      ...workspace,
      role,
      canManage: creatorId === actor.id && role === "Admin",
    })),
    invites,
  };
}
export async function createWorkspace(actor: Actor, input: unknown) {
  if (!(await hasFeature(actor.id, "TEAM_WORKSPACES"))) throw new NotFoundError();
  const fields = workspaceFields.parse(input);
  const create = (tx: Tx) =>
    tx.teamWorkspace.create({
      data: {
        ...fields,
        creatorId: actor.id,
        members: { create: { userId: actor.id, role: "Admin", approver: true } },
        states: {
          create: [
            { kind: "draft", name: "Draft", position: 0 },
            { kind: "review", name: "In review", position: 1000 },
            { kind: "approved", name: "Approved", position: 1001 },
          ],
        },
      },
      select: { id: true },
    });
  if (!pricingEnabled()) return create(prisma);
  const workspace = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, actor.id);
    await checkTeam(tx, actor.id, { workspace: true });
    return create(tx);
  });
  await recordFunnelEvent(actor.id, "workspace_created", { key: workspace.id, planAtTime: true });
  return workspace;
}
export async function acceptInvite(actor: Actor, workspaceId: string, inviteId: string) {
  const accepted = await prisma.$transaction(async (tx) => {
    const owner = pricingEnabled()
      ? await tx.teamWorkspace.findUnique({ where: { id: workspaceId }, select: { creatorId: true } })
      : null;
    if (owner) await lockUserForQuota(tx, owner.creatorId);
    await lockWorkspace(tx, workspaceId);
    const invite = await tx.teamInvite.findFirst({
      where: { id: inviteId, workspaceId, email: actor.email.toLowerCase(), expiresAt: { gt: new Date() } },
    });
    if (!actor.emailVerified || !invite)
      throw new NotFoundError(serverMessage("Invitation expired or unavailable for this email"));
    if (await tx.teamMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actor.id } } }))
      throw new ConflictError(serverMessage("Already a member"));
    if (pricingEnabled()) {
      if (!owner || !(await tx.teamWorkspace.findFirst({ where: { id: workspaceId, creatorId: owner.creatorId } })))
        throw new ConflictError("Workspace changed. Try again.");
      await checkTeam(tx, owner.creatorId, { member: actor.id, role: invite.role, approver: invite.approver });
    }
    await tx.teamMember.create({
      data: { workspaceId, userId: actor.id, role: invite.role, approver: invite.approver },
    });
    await tx.teamInvite.delete({ where: { id: invite.id } });
    return { id: workspaceId, owner: owner?.creatorId };
  });
  if (accepted.owner) await recordFunnelEvent(accepted.owner, "invite_accepted", { key: inviteId, planAtTime: true });
  return { id: accepted.id };
}
function includesYouTube(snapshot: Prisma.JsonValue) {
  const { variants } = snapshot as { variants?: { platform: string }[] };
  return variants?.some(({ platform }) => platform === "youtube") ?? false;
}
export async function readWorkspace(
  actor: Actor,
  id: string,
  options?: { postId?: string; stateId?: string; page: number; limit: number },
  web = false,
) {
  const showMetrics = web && (await hasFeature(actor.id, "POST_ANALYTICS"));
  const postFilter = { id: options?.postId, stateId: options?.stateId };
  return prisma.$transaction(
    async (tx) => {
      const member = await membership(tx, id, actor.id);
      const workspace = await tx.teamWorkspace.findUniqueOrThrow({
        where: { id },
        include: {
          members: {
            include: { user: { select: { name: true, email: true, image: true } } },
            orderBy: { user: { name: "asc" } },
          },
          states: { orderBy: [{ position: "asc" }, { id: "asc" }] },
          threadsScheduleMarkers: { select: calendarMarkerSelect },
          posts: {
            where: postFilter,
            orderBy: [{ plannedAt: "asc" }, { id: "asc" }],
            ...(options && { skip: (options.page - 1) * options.limit, take: options.limit }),
            include: {
              reviews: {
                orderBy: { requestedAt: "desc" },
                include: {
                  deliveries: {
                    select: {
                      id: true,
                      status: true,
                      // Human-readable outcome only; errorDetails may hold provider diagnostics.
                      errorMessage: true,
                      accountResults: web,
                      accounts: {
                        where: { workspaceId: id },
                        select: { id: web, platform: true, displayName: true, username: true },
                      },
                    },
                  },
                },
              },
              events: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
            },
          },
          files: { select: { id: true, filename: true, mime: true, size: true } },
          invites:
            member.role === "Admin" ? { where: { expiresAt: { gt: new Date() } }, orderBy: { email: "asc" } } : false,
        },
      });
      const accounts = await tx.connectedAccount.findMany({
        where: { userId: workspace.creatorId, workspaceId: id, ...(!web && { platform: { not: "youtube" } }) },
        select: {
          id: true,
          platform: true,
          username: true,
          displayName: true,
          platformAccountId: true,
          profilePicture: true,
          updatedAt: true,
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      // Only expose account-specific receipts. Provider payloads and private diagnostics stay server-side.
      const deliveries = workspace.posts.flatMap((post) => post.reviews.flatMap((review) => review.deliveries));
      const metrics =
        showMetrics && deliveries.length > 0
          ? await tx.postAnalytics.findMany({
              where: {
                postId: { in: deliveries.map((d) => d.id) },
                account: { workspaceId: id },
                userId: workspace.creatorId,
                platform: {
                  in: await scopedFeaturePlatforms("POST_ANALYTICS", actor.id, workspace.creatorId, undefined, tx),
                },
              },
              select: {
                postId: true,
                accountId: true,
                views: true,
                likes: true,
                comments: true,
                shares: true,
                engagements: true,
                fetchedAt: true,
              },
            })
          : [];
      const failedIds = web ? deliveries.filter((d) => d.status === "failed").map((d) => d.id) : [];
      const checkpoints =
        failedIds.length > 0
          ? await tx.publishCheckpoint.findMany({
              where: { postId: { in: failedIds } },
              select: { postId: true, state: true },
            })
          : [];
      const lookup = new Map(metrics.map((row) => [row.postId + "/" + row.accountId, row]));
      const posts = workspace.posts.map((post) => ({
        ...post,
        reviews: post.reviews.map((review) => ({
          ...review,
          deliveries: review.deliveries.map(({ accountResults, ...delivery }) => ({
            ...delivery,
            // Other apps see that a YouTube delivery failed, not what YouTube answered.
            ...(!web &&
              delivery.errorMessage &&
              includesYouTube(review.snapshot) && {
                errorMessage: YOUTUBE_RESULT_MESSAGE,
              }),
            ...(web &&
              delivery.status === "failed" && {
                unsent: reachedNoPlatform(
                  accountResults,
                  checkpoints.filter((checkpoint) => checkpoint.postId === delivery.id),
                ),
              }),
            accounts: [
              ...delivery.accounts.map((account) => {
                if (!web && account.platform === "youtube")
                  return { platform: account.platform, displayName: null, username: null };
                if (!web)
                  return { platform: account.platform, displayName: account.displayName, username: account.username };
                const result = (accountResults as AccountResultsMap | null)?.[account.id];
                const row = lookup.get(delivery.id + "/" + account.id);
                return {
                  ...account,
                  success: result?.platformData?.status === "FAILED" ? false : result?.success,
                  publicationConfirmed: result?.platformData?.status === "PUBLISH_COMPLETE",
                  completedAt: result?.completedAt,
                  ...(result?.success === false && {
                    message: result.message,
                    reconnect: result.error === "CREDENTIALS_ERROR",
                    unknown: result.error === "PUBLISH_OUTCOME_UNKNOWN",
                  }),
                  postUrl: result?.postUrl && /^https?:\/\//i.test(result.postUrl) ? result.postUrl : undefined,
                  analytics: row?.fetchedAt
                    ? {
                        views: row.views,
                        likes: row.likes,
                        comments: row.comments,
                        shares: row.shares,
                        engagements: row.engagements,
                        updatedAt: row.fetchedAt.toISOString(),
                        hasData: [row.views, row.likes, row.comments, row.shares].some((v) => v !== null),
                      }
                    : undefined,
                };
              }),
              ...(web && delivery.status === "failed"
                ? disconnectedDestinations(review.snapshot, delivery.accounts, accountResults)
                : []),
            ],
          })),
        })),
      }));
      const pagination = options && {
        page: options.page,
        limit: options.limit,
        total: await tx.teamPost.count({ where: { workspaceId: id, ...postFilter } }),
      };
      return {
        ...workspace,
        posts,
        invites: workspace.invites ?? [],
        member,
        accounts,
        ...(pagination && { pagination }),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
