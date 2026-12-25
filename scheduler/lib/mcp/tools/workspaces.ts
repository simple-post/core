import { unlink } from "node:fs/promises";

import { z } from "zod";

import { disconnectAccount } from "@/lib/accounts/disconnect";
import { engagementPlatforms } from "@/lib/engagement";
import { API_UPLOAD_MAX_BYTES } from "@/lib/media-limits";
import { prisma } from "@/lib/prisma";
import { BadRequestError, NotFoundError } from "@/lib/utils/errors";
import {
  acceptInvite,
  authorize,
  createWorkspace,
  listWorkspaces,
  membership,
  readWorkspace,
} from "@/lib/workspaces/access";
import { applyWorkspaceCommand, updatePersonalWorkspace } from "@/lib/workspaces/commands";
import {
  personalWorkspaceFields,
  workspaceFields,
  workspaceIdSchema,
  workspacePostCommandSchema,
  workspaceSettingsCommandSchema,
} from "@/lib/workspaces/contracts";
import { fileRange, readFile, saveFile } from "@/lib/workspaces/files";
import { assertSupportedAccounts, youtubeTeamPost, youtubeUnsupported } from "@/lib/youtube/api-access";

import { getAppBaseUrl, hasMcpScope } from "../config";
import { registerMeasuredTool } from "../registration";
import { TIKTOK_INTERACTION_GUIDANCE } from "../tiktok-interactions";
import { mcpReconnectUrl, resolveMcpWorkspace } from "../workspace-scope";
import { youtubeMcpHint } from "../youtube-access";
import { youtubeAnalyticsToolGuidance } from "../youtube-analytics";

import { listAccounts } from "./accounts";
import { createUploadMediaSchema, resolveUploadSource } from "./media";

import type { McpToolAuthContext } from "../server";
import type { CallToolResult, McpServer, StandardSchemaWithJSON } from "@modelcontextprotocol/server";

const id = workspaceIdSchema;
const workspace = { workspaceId: id.describe("Team workspace ID returned by list_workspaces.") };
const getWorkspaceSchema = z.object({
  ...workspace,
  postId: id.optional().describe("Inspect one team post, including its reviews, discussion, and delivery history."),
  stateId: id.optional().describe("Show only posts in this workflow state."),
  page: z.int().min(1).max(100_000).default(1),
  limit: z.int().min(1).max(50).default(10),
  includeLogo: z.boolean().default(false).describe("Include the inline workspace logo image."),
});
const workspaceIndexCommand = z.discriminatedUnion("action", [
  workspaceFields.extend({ action: z.literal("create") }),
  personalWorkspaceFields.extend({ action: z.literal("personalSettings") }),
  z.object({ action: z.literal("accept"), ...workspace, inviteId: id }),
]);
function createUploadWorkspaceFileSchema(includeDocuments = false) {
  return z
    .object({
      ...workspace,
      ...createUploadMediaSchema(includeDocuments).pick({ file: true, url: true, filename: true, mimeType: true })
        .shape,
    })
    .refine(({ file, url }) => Boolean(file) !== Boolean(url), { message: "Provide one file attachment or URL." });
}
const maxReadBytes = 256 * 1024;

function fileUrl(workspaceId: string, fileId: string) {
  return `${getAppBaseUrl()}/api/v1/workspaces/${encodeURIComponent(workspaceId)}/files/${encodeURIComponent(fileId)}`;
}

function result(data: Record<string, unknown>, message?: string): CallToolResult {
  // Match the browser API's JSON representation for timestamps.
  const json = JSON.stringify(data);
  return {
    structuredContent: JSON.parse(json),
    content: [{ type: "text", text: message ?? json }],
  };
}

export function registerWorkspaceTools(
  server: McpServer,
  context: McpToolAuthContext,
  onError: (error: unknown) => CallToolResult,
) {
  const actor = context.workspaceActor;
  if (!context.teamWorkspacesEnabled || !actor) return;

  function tool<S extends z.ZodType>(
    name: string,
    title: string,
    description: string,
    schema: S,
    access: { write?: boolean; destructive?: boolean; external?: boolean; fileParam?: boolean; appOnly?: boolean },
    handle: (input: StandardSchemaWithJSON.InferOutput<S>) => Promise<CallToolResult>,
  ) {
    const personalBillingApplies = name === "disconnect_workspace_account";
    const scope = access.write ? "posts:write" : "posts:read";
    if (!hasMcpScope(context.scope, scope) || (personalBillingApplies && context.readOnly)) return;
    registerMeasuredTool(
      // Workspace membership and roles gate collaboration. Release still checks the owner's publishing plan.
      { ...context, readOnly: personalBillingApplies && context.readOnly },
      server,
      name,
      {
        title,
        description,
        inputSchema: schema,
        annotations: {
          readOnlyHint: !access.write,
          destructiveHint: access.destructive ?? false,
          idempotentHint: !access.write,
          openWorldHint: access.external ?? false,
        },
        _meta: {
          securitySchemes: [{ type: "oauth2", scopes: [scope] }],
          ...(access.appOnly ? { ui: { visibility: ["app"] } } : {}),
          ...([
            "list_workspaces",
            "get_team_workspace",
            "get_workspace_connections",
            "manage_workspaces",
            "manage_team_workspace",
            "update_workspace_post",
            "disconnect_workspace_account",
            "upload_workspace_file",
            "read_workspace_file",
          ].includes(name) && {
            ui: { visibility: ["model", "app"] },
          }),
          ...(access.fileParam && { "openai/fileParams": ["file"] }),
        },
      },
      async (input) => {
        try {
          return await handle(input);
        } catch (error) {
          return onError(error);
        }
      },
    );
  }

  tool(
    "list_workspaces",
    "List workspaces",
    "List the Personal Workspace, team workspaces with membership roles, and pending invitations. Choose the team workspace ID explicitly on subsequent calls.",
    z.object({ includeLogos: z.boolean().default(false) }),
    {},
    async ({ includeLogos }) => {
      const { personal, workspaces, invites } = await listWorkspaces(actor);
      return result({
        personal: { ...personal, logo: includeLogos ? personal.logo : undefined },
        workspaces: workspaces.map(({ logo, ...entry }) => ({ ...entry, logo: includeLogos ? logo : undefined })),
        invites,
      });
    },
  );

  tool(
    "get_team_workspace",
    "Read a team workspace",
    `Read workspace settings, workflow states, members, invitations visible to admins, files, accounts available for publishing, and a page of team posts with discussion and review history. Use postId for one post. ${youtubeAnalyticsToolGuidance}`,
    getWorkspaceSchema,
    {},
    async ({ workspaceId, includeLogo, ...filters }) => {
      const { logo, ...details } = await readWorkspace(actor, workspaceId, filters);
      if (filters.postId && details.posts.length === 0) throw new NotFoundError("Post not found");
      return result({
        ...details,
        logo: includeLogo ? logo : undefined,

        files: details.files.map((file) => ({ ...file, url: fileUrl(workspaceId, file.id) })),
      });
    },
  );

  if (context.pluginExtensionsEnabled) {
    tool(
      "get_simplepost_team_workspace",
      "Read a team workspace",
      "Read a team workspace",
      z.object(workspace),
      { appOnly: true },
      async ({ workspaceId }) => {
        // Team records use the same JSON representation as the authenticated web screen.
        const details = await readWorkspace(actor, workspaceId);
        const engaged = await engagementPlatforms(details.creatorId, actor.id);
        const accounts = details.accounts.map((account) => ({
          ...account,
          ...(engaged.includes(account.platform) && { outboundMentionsEnabled: true }),
        }));
        const snapshot = JSON.stringify({ ...details, accounts });
        return {
          structuredContent: { ready: true },
          content: [{ type: "text", text: "Read a team workspace" }],
          _meta: JSON.parse(snapshot),
        };
      },
    );
  }

  tool(
    "manage_workspaces",
    "Create or join a workspace",
    "Create a team workspace, accept an invitation for the user's verified email, or update the Personal Workspace name, color, and logo.",
    z.object({ command: workspaceIndexCommand }),
    { write: true },
    async ({ command }) => {
      if (command.action === "accept") return result(await acceptInvite(actor, command.workspaceId, command.inviteId));
      if (command.action === "personalSettings") return result(await updatePersonalWorkspace(actor.id, command));
      return result(await createWorkspace(actor, command));
    },
  );

  tool(
    "manage_team_workspace",
    "Manage a team workspace",
    "Admin actions for workspace name, description, color, logo, member roles and approver access, invitations, file removal and permanent workspace deletion by confirmed name. Check invitationEmailSent before reporting delivery.",
    z.object({ ...workspace, command: workspaceSettingsCommandSchema }),
    { write: true, destructive: true, external: true },
    async ({ workspaceId, command }) =>
      result({
        workspaceId,
        action: command.action,
        ...(await applyWorkspaceCommand(actor, workspaceId, command)),
      }),
  );

  tool(
    "update_workspace_post",
    "Manage a team workspace post",
    `Create or edit a team draft, submit for review, approve or request changes, comment, schedule an untimed approval, or delete. Read the workspace first for current IDs and revision. Review decisions target the current review. Approvers may approve directly. Approval automatically schedules timed posts. Omit intent for a draft. Use review to submit a timed draft, or schedule to approve and schedule. Only approvers may use now with plannedAt null to publish immediately. ${TIKTOK_INTERACTION_GUIDANCE}`,
    z.object({ ...workspace, command: workspacePostCommandSchema }),
    { write: true, destructive: true, external: true },
    async ({ workspaceId, command }) => {
      const ids = [
        ...("postId" in command ? [command.postId] : []),
        ...("quotePostId" in command && command.quotePostId ? [command.quotePostId] : []),
      ];
      if (
        ids.length > 0 &&
        (await prisma.teamPost.findFirst({
          where: {
            workspaceId,
            workspace: { members: { some: { userId: actor.id } } },
            id: { in: ids },
            ...youtubeTeamPost,
          },
          select: { id: true },
        }))
      )
        youtubeUnsupported();
      let skipped = false;
      if ("variants" in command) {
        const variants = command.variants.filter((v) => v.platform !== "youtube");
        if (variants.length === 0) youtubeUnsupported();
        skipped = variants.length !== command.variants.length;
        command.variants = variants;
        // The workspace service verifies each account against its declared platform under lock.
      }
      const receipt = await applyWorkspaceCommand(actor, workspaceId, command);
      return result({
        ...receipt,
        ...(skipped && { notice: youtubeMcpHint }),
        workspaceId,
        action: command.action,
        postId: "postId" in command ? command.postId : receipt.id,
      });
    },
  );

  tool(
    "get_workspace_connections",
    "Read team workspace connections",
    "List all social accounts connected to this team workspace, with credential status. Workspace admins get links to connect or reconnect accounts in the browser.",
    z.object(workspace),
    {},
    async ({ workspaceId }) => {
      const scope = await resolveMcpWorkspace(context, workspaceId);
      const accounts = await listAccounts(scope.userId, workspaceId, {
        canEdit: scope.canEdit,
        actorId: context.userId,
      });
      const query = new URLSearchParams({ workspace: workspaceId, onboarding: "connect" });
      return result({
        workspaceId,
        canManage: scope.canManage,
        connectUrl: scope.canConnect ? `${getAppBaseUrl()}/accounts?${query}` : undefined,
        accounts: accounts.accounts.map((account) => ({
          ...account,
          reconnectUrl: scope.canConnect ? mcpReconnectUrl(account.accountId, "/accounts", workspaceId) : undefined,
        })),
      });
    },
  );

  tool(
    "disconnect_workspace_account",
    "Disconnect a team workspace account",
    "Disconnect the selected social account from this team workspace. This can affect scheduled deliveries and removes access to analytics and Inbox data for that connection. Only the workspace owner can disconnect it.",
    z.object({ ...workspace, accountId: id }),
    { write: true, destructive: true },
    async ({ workspaceId, accountId }) => {
      const scope = await resolveMcpWorkspace(context, workspaceId, true);
      await assertSupportedAccounts(scope.userId, [accountId]);
      await disconnectAccount(scope.userId, workspaceId, accountId);
      return result({ disconnected: true, workspaceId, accountId });
    },
  );

  tool(
    "upload_workspace_file",
    "Upload a private workspace file",
    "Import a registered attachment or a publicly downloadable media URL into the workspace’s private library. Pass exactly one source. Uses the same formats and up to 500 MiB per upload as upload_media, subject to image and provider limits. Use the returned file ID in post variants.",
    createUploadWorkspaceFileSchema(Boolean(context.bigBangEnabled)),
    { write: true, external: true, fileParam: true },
    async ({ workspaceId, ...input }) => {
      authorize(await membership(prisma, workspaceId, actor.id), "editPost");
      const source = await resolveUploadSource(input);
      try {
        const saved = await saveFile(actor, workspaceId, source.filename, source.tempPath);
        return result({ ...saved, url: fileUrl(workspaceId, saved.id) });
      } finally {
        await unlink(source.tempPath).catch(() => {});
      }
    },
  );

  tool(
    "read_workspace_file",
    "Read a private workspace file",
    "Read private workspace media by file ID. Use the browser URL to preview or download it, or pass offset to fetch a chunk of bytes as base64. Continue from nextOffset when it is present.",
    z.object({ ...workspace, fileId: id, offset: z.int().min(0).max(API_UPLOAD_MAX_BYTES).optional() }),
    {},
    async ({ workspaceId, fileId, offset }) => {
      const file = await readFile(actor, workspaceId, fileId);
      const metadata = {
        fileId,
        name: file.filename,
        mime: file.mime,
        size: file.size,
        url: fileUrl(workspaceId, fileId),
      };
      if (offset === undefined) return result(metadata);
      if (offset >= metadata.size) throw new BadRequestError("Offset exceeds file size");
      const end = Math.min(offset + maxReadBytes, metadata.size);
      const bytes = await fileRange(file, offset, end);
      const base64 = bytes.toString("base64");
      const chunk = result(
        { ...metadata, offset, base64, nextOffset: end < metadata.size ? end : undefined },
        `Read bytes ${offset} to ${end - 1} of ${file.filename}.`,
      );
      chunk.content.push({
        type: "resource",
        resource: {
          uri: `${metadata.url}#bytes=${offset}-${end - 1}`,
          mimeType: "application/octet-stream",
          blob: base64,
        },
      });
      return chunk;
    },
  );
}
