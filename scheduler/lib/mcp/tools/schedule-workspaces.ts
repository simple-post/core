import { getAppBaseUrl, hasMcpScope } from "@/lib/mcp/config";
import type { McpToolAuthContext } from "@/lib/mcp/server";
import { resolveMcpWorkspace } from "@/lib/mcp/workspace-scope";
import { prisma } from "@/lib/prisma";
import { calendarMarkerSelect } from "@/lib/threads-schedule-markers";
import { NotFoundError } from "@/lib/utils/errors";
import { youtubeTeamPost } from "@/lib/youtube/api-access";

export async function scheduleWorkspaceChoices(context: McpToolAuthContext) {
  if (!context.teamWorkspacesEnabled || !hasMcpScope(context.scope, "posts:read")) return undefined;
  const [personal, memberships] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: context.userId },
      select: { personalWorkspaceName: true, personalWorkspaceColor: true },
    }),
    prisma.teamMember.findMany({
      where: { userId: context.userId },
      orderBy: [{ workspace: { name: "asc" } }, { workspaceId: "asc" }],
      select: { workspace: { select: { id: true, name: true, color: true } } },
    }),
  ]);
  return [
    { id: null, name: personal.personalWorkspaceName, color: personal.personalWorkspaceColor },
    ...memberships.map(({ workspace }) => workspace),
  ];
}

export async function loadTeamCalendar(context: McpToolAuthContext, id: string, from: Date, to: Date) {
  await resolveMcpWorkspace(context, id);
  const plannedAt = { gte: from, lt: to };
  const workspace = await prisma.teamWorkspace.findFirst({
    where: { id, members: { some: { userId: context.userId } } },
    select: {
      id: true,
      name: true,
      color: true,
      creatorId: true,
      members: { where: { userId: context.userId }, select: { role: true, approver: true } },
      threadsScheduleMarkers: { where: { scheduledFor: plannedAt }, select: calendarMarkerSelect },
      posts: {
        where: { plannedAt },
        orderBy: [{ plannedAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          title: true,
          plannedAt: true,
          variants: true,
          deliveredAt: true,
          currentReviewId: true,
          state: { select: { name: true } },
          reviews: {
            select: {
              id: true,
              deliveries: { select: { status: true, errorMessage: true } },
            },
          },
        },
      },
    },
  });
  const member = workspace?.members[0];
  if (!workspace || !member) throw new NotFoundError("Workspace not found");
  const youtubePosts = await prisma.teamPost.findMany({
    where: { ...youtubeTeamPost, workspaceId: id, plannedAt },
    select: { id: true },
  });
  const youtubeIds = new Set(youtubePosts.map((post) => post.id));
  const canWrite = hasMcpScope(context.scope, "posts:write");
  const canEdit = canWrite && (member.role === "Admin" || member.role === "Editor");
  return {
    workspace: { id: workspace.id, name: workspace.name, color: workspace.color },
    markers: workspace.threadsScheduleMarkers,
    permissions: {
      canReadAccounts: hasMcpScope(context.scope, "posts:read"),
      canEdit,
      canApprove: canWrite && member.approver,
      canSchedule: !context.readOnly && canEdit && workspace.creatorId === context.userId,
    },
    posts: workspace.posts.flatMap((post) => {
      if (!post.plannedAt) return [];
      const deliveries = post.reviews.find((review) => review.id === post.currentReviewId)?.deliveries ?? [];
      const variants = Array.isArray(post.variants) ? post.variants : [];
      const publishedOutsideSimplePost = variants.every(
        (value) => value && typeof value === "object" && "accountId" in value && !value.accountId,
      );
      if (post.deliveredAt && deliveries.length === 0 && !publishedOutsideSimplePost) return [];
      const platforms = [
        ...new Set(
          variants.flatMap((value) =>
            value && typeof value === "object" && "platform" in value && typeof value.platform === "string"
              ? [value.platform]
              : [],
          ),
        ),
      ];
      let status = "draft";
      if (post.deliveredAt) {
        if (deliveries.some((item) => ["failed", "partial"].includes(item.status))) status = "failed";
        else if (deliveries.every((item) => item.status === "published")) status = "published";
        else status = deliveries.some((item) => item.status === "pending") ? "pending" : "scheduled";
      }
      return [
        {
          id: post.id,
          message: post.title,
          scheduledFor: post.plannedAt,
          status,
          platforms,
          workflowState: post.state.name,
          ...(youtubeIds.has(post.id) && {
            webUrl: `${getAppBaseUrl()}/posts/${encodeURIComponent(post.id)}?workspace=${encodeURIComponent(id)}`,
          }),
          errorMessage: deliveries.find((item) => item.errorMessage)?.errorMessage ?? null,
        },
      ];
    }),
  };
}
