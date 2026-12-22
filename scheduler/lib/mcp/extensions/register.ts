import { createHash } from "node:crypto";

import { type McpServer } from "@modelcontextprotocol/server";
import { Feature } from "@prisma/client";
import { generateFileKey, getOwnedStorageKeyFromUrl, getPresignedUploadUrl } from "@simple-post/sdk";
import { z } from "zod";

import { appSettings } from "@/lib/config/runtime";
import { env } from "@/lib/env";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { getAppBaseUrl, hasMcpScope, type McpScope } from "@/lib/mcp/config";
import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { registerMeasuredTool } from "@/lib/mcp/registration";
import type { McpToolAuthContext } from "@/lib/mcp/server";
import { getEditorScheduleSlots } from "@/lib/mcp/tools/schedule";
import { WORKSPACE_WIDGET_URI, EDITOR_WIDGET_URI } from "@/lib/mcp/ui/resources";
import { mcpWorkspaceId, resolveMcpWorkspace } from "@/lib/mcp/workspace-scope";
import { API_UPLOAD_MAX_BYTES } from "@/lib/media-limits";
import { canCreatePhotoVideo, hasPhotoVideoAccess } from "@/lib/photo-video/access";
import { readPreviewChunk } from "@/lib/photo-video/preview-chunk";
import { photoBytes } from "@/lib/photo-video/project";
import { listPinterestBoards } from "@/lib/pinterest/boards";
import {
  publishingSettingsSchema,
  timeZoneSchema,
  readPublishingPreferences,
  updatePublishingPreferences,
} from "@/lib/preferences/publishing";
import { getAccountTikTokCreatorInfo } from "@/lib/tiktok/account-creator-info";
import { ForbiddenError } from "@/lib/utils/errors";

import { getExtensionEditorSchemas, sessionCommitSchema } from "./contracts";
import { EXTENSION_TOOL_ANNOTATIONS } from "./tool-annotations";
import { EXTENSION_TOOL_DESCRIPTIONS } from "./tool-descriptions";
import {
  commitEditor,
  loadWorkspace,
  proposeEdit,
  readEditor,
  startEditor,
  updateEditor,
  validateEditor,
  workspaceInputSchema,
} from "./workspace";

const videoTools = new Set([
  "open_video_editor",
  "read_post_video_photo",
  "prepare_post_video_depth",
  "prepare_post_video_upload",
]);

type ErrorResult = (
  error: unknown,
  context: McpToolAuthContext,
) => { content: Array<{ type: "text"; text: string }>; isError: boolean; _meta: Record<string, unknown> };

export function registerExtensionTools(server: McpServer, context: McpToolAuthContext, errorResult: ErrorResult) {
  // ext-apps forwards icons, though its compatibility config type omits them.
  const toolIcons = {
    icons: [{ src: `${getAppBaseUrl()}/simplepost-sidebar-sp-v1.svg`, mimeType: "image/svg+xml" }],
  };
  const meta = {
    securitySchemes: [{ type: "oauth2", scopes: ["accounts:read", "posts:read", "posts:validate", "posts:write"] }],
    ui: { visibility: ["model", "app"] },
  };
  async function guard(scopes: McpScope[]) {
    if (!(await hasFeature(context.userId, Feature.PLUGIN_EXTENSIONS)))
      throw new ForbiddenError(
        serverMessage("The SimplePost workspace is currently unavailable. Existing posting tools remain available."),
      );
    for (const scope of scopes)
      if (!hasMcpScope(context.scope, scope))
        throw new ForbiddenError(
          serverMessage("Reconnect SimplePost to approve the required access ({{scope}}).", { scope: String(scope) }),
        );
  }
  function tool<S extends z.ZodObject>(
    name: keyof typeof EXTENSION_TOOL_ANNOTATIONS,
    title: string,
    schema: S,
    scopes: McpScope[],
    handler: (input: z.infer<S>) => Promise<unknown>,
    extraMeta: Record<string, unknown> = {},
    outputSchema?: z.ZodObject,
    appPayload = false,
  ) {
    const requiresVideoEditor = videoTools.has(name);
    if (requiresVideoEditor && !context.videoEditorEnabled) return;
    registerMeasuredTool(
      context,
      server,
      name,
      {
        title,
        description: EXTENSION_TOOL_DESCRIPTIONS[name],
        inputSchema: schema.shape,
        ...(outputSchema ? { outputSchema } : {}),
        annotations: EXTENSION_TOOL_ANNOTATIONS[name],
        ...toolIcons,
        _meta: { ...meta, securitySchemes: [{ type: "oauth2", scopes }], ...extraMeta },
      },
      async (input) => {
        try {
          await guard(scopes);
          if (requiresVideoEditor && !(await hasFeature(context.userId, Feature.VIDEO_EDITOR)))
            throw new ForbiddenError();
          const result = await handler(schema.parse(input));

          if (appPayload)
            return {
              structuredContent: { ready: true },
              content: [{ type: "text" as const, text: title }],
              _meta: result as Record<string, unknown>,
            };
          return {
            // eslint-disable-next-line unicorn/prefer-structured-clone -- Normalize Dates and undefined for MCP JSON.
            structuredContent: JSON.parse(JSON.stringify(result)) as Record<string, unknown>,
            content: [{ type: "text" as const, text: `${title}: ${JSON.stringify(result)}` }],
          };
        } catch (error) {
          return errorResult(error, context);
        }
      },
    );
  }
  const workspace = async (input: z.infer<typeof workspaceInputSchema>) => ({
    ...(await loadWorkspace(context.userId, input, context)),
    accountsUrl: `${getAppBaseUrl()}/accounts?onboarding=connect`,
    connectionLinks: getAccountConnectionLinks(context.userId),
    trial: context.dashboardTrial ?? null,
    profileInitial: context.workspaceActor?.name.trim().charAt(0) || null,
    canWrite: !context.readOnly && hasMcpScope(context.scope, "posts:write"),
    hostedBilling: !env.SELF_HOSTED,
    canValidate: hasMcpScope(context.scope, "posts:validate"),
    analyticsEnabled: Boolean(context.postAnalyticsEnabled),
    inboxEnabled: Boolean(context.socialInboxEnabled),
    teamWorkspacesEnabled: Boolean(context.teamWorkspacesEnabled && context.workspaceActor),
    canCollaborate: hasMcpScope(context.scope, "posts:write"),
    imageFittingEnabled: await hasFeature(context.userId, Feature.IMAGE_FITTING),
    instagramPublishingEnabled: await hasFeature(context.userId, Feature.BIGBANG),
    ...(context.videoEditorEnabled && { videoEditorEnabled: true }),
    ...(canCreatePhotoVideo(context.scope, context.videoEditorEnabled) && { photoVideoEnabled: true }),
    onboarding: context.readOnly
      ? null
      : {
          dismissalId: createHash("sha256").update(context.userId).digest("hex"),
          trialDays: context.onboardingTrialDays ?? null,
        },
  });
  const openerMeta = (uri: string, type: "global" | "thread") => ({
    ui: { resourceUri: uri, visibility: ["model", "app"] },
    "openai/outputTemplate": uri,
    "openai/ui": { entrypoints: [{ type }] },
  });
  tool(
    "open_simplepost_workspace",
    "SimplePost",
    workspaceInputSchema,
    ["posts:read", "accounts:read"],
    workspace,
    openerMeta(WORKSPACE_WIDGET_URI, "global"),
  );
  tool(
    "get_simplepost_workspace",
    "Refresh the publishing workspace",
    workspaceInputSchema,
    ["posts:read", "accounts:read"],
    workspace,
  );
  tool(
    "open_post_editor",
    "Post editor",
    z.object({ postId: z.string().optional(), editor: z.enum(["post", "video"]).optional() }),
    ["posts:read", "accounts:read"],
    async ({ postId, editor }) => {
      if (
        editor === "video" &&
        (!canCreatePhotoVideo(context.scope, context.videoEditorEnabled) ||
          !(await hasPhotoVideoAccess(context.userId)))
      ) {
        throw new ForbiddenError();
      }
      return {
        ...(await workspace(workspaceInputSchema.parse({}))),
        requestedPostId: editor === "video" ? null : (postId ?? null),
        ...(editor === "video" && { openPhotoVideo: true }),
        kind: "editor_launch",
      };
    },
    openerMeta(EDITOR_WIDGET_URI, "thread"),
  );
  tool(
    "open_video_editor",
    "Create video from draft photos",
    z.object({ postId: z.string().min(1) }),
    ["posts:read", "accounts:read", "posts:write"],
    async ({ postId }) => ({
      ...(await workspace(workspaceInputSchema.parse({}))),
      requestedPostId: postId,
      openVideo: true,
      videoEditorUrl: `${getAppBaseUrl()}/posts/${encodeURIComponent(postId)}/edit`,
      kind: "editor_launch",
    }),
    openerMeta(EDITOR_WIDGET_URI, "thread"),
  );
  tool(
    "read_post_video_photo",
    "Read draft photo for video preview",
    z.object({
      sessionId: z.string().uuid(),
      url: z.string().url().max(2048),
      offset: z.number().int().min(0).lt(photoBytes),
    }),
    ["posts:read"],
    async ({ sessionId, url, offset }) => {
      if (!getOwnedStorageKeyFromUrl(url, context.userId)) throw new ForbiddenError();
      const { content } = await readEditor(context.userId, sessionId);
      const attached = [content, ...Object.values(content.accountOverrides)].some((variant) =>
        variant.media?.some((item) => item.type === "image" && item.url === url),
      );
      if (!attached) throw new ForbiddenError();
      return readPreviewChunk(url, offset, photoBytes, (type) =>
        ["image/jpeg", "image/png", "image/webp"].includes(type),
      );
    },
    { ui: { visibility: ["app"] } },
    undefined,
    true,
  );
  tool(
    "prepare_post_video_depth",
    "Prepare depth for a draft photo",
    z.object({ url: z.string().url().max(2048) }),
    ["posts:read"],
    async ({ url }) => {
      if (!getOwnedStorageKeyFromUrl(url, context.userId)) throw new ForbiddenError();
      const endpoint = appSettings.VIDEO_DEPTH_URL;
      const token = appSettings.VIDEO_DEPTH_TOKEN;
      if (!endpoint || !token) throw new Error("Parallax is unavailable. You can still use pan and zoom.");
      const signal = AbortSignal.timeout(25_000);
      const photo = await fetch(url, { redirect: "error", signal });
      const type = photo.headers.get("content-type")?.split(";")[0];
      if (!photo.ok || !photo.body || !type) throw new Error("Could not read the selected photo.");
      const options: RequestInit & { duplex: "half" } = {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": type },
        body: photo.body,
        duplex: "half",
        redirect: "error",
        signal,
      };
      const response = await fetch(new URL("/v1/depth", endpoint), options);
      if (!response.ok || response.headers.get("content-type") !== "image/png")
        throw new Error("Could not prepare depth.");
      return { depthPng: Buffer.from(await response.arrayBuffer()).toString("base64") };
    },
    { ui: { visibility: ["app"] } },
    undefined,
    true,
  );
  tool(
    "prepare_post_video_upload",
    "Prepare MP4 upload to draft",
    z.object({ sessionId: z.string().uuid(), size: z.number().int().positive().max(API_UPLOAD_MAX_BYTES) }),
    ["posts:write"],
    async ({ sessionId, size }) => {
      const current = await readEditor(context.userId, sessionId);
      if (
        ["published", "pending", "failed"].includes(current.status ?? "") ||
        current.committing ||
        current.remotelyChanged
      )
        throw new ForbiddenError();
      return getPresignedUploadUrl(generateFileKey(context.userId, "photo-video.mp4"), "video/mp4", 300, {
        contentLength: size,
      });
    },
    { ui: { visibility: ["app"] } },
    undefined,
    true,
  );
  tool(
    "start_post_editor_session",
    "Start a working copy",
    z.object({ postId: z.string().optional() }),
    ["posts:read", "accounts:read", "posts:write"],
    ({ postId }) => startEditor(context.userId, postId),
  );
  tool(
    "read_post_editor_session",
    "Read a working copy",
    z.object({ sessionId: z.string().uuid() }),
    ["posts:read"],
    ({ sessionId }) => readEditor(context.userId, sessionId),
  );
  const { sessionUpdateSchema, sessionValidationSchema, proposalSchema } = getExtensionEditorSchemas(
    Boolean(context.bigBangEnabled),
  );
  tool("update_post_editor_session", "Keep editor changes", sessionUpdateSchema, ["posts:write"], (input) =>
    updateEditor(context.userId, input),
  );
  tool(
    "propose_post_edit",
    "Propose writing changes to the selected editor",
    proposalSchema,
    ["posts:read", "posts:write"],
    (input) => proposeEdit(context.userId, input),
  );
  tool(
    "commit_post_editor_session",
    "Save, schedule or publish the reviewed editor",
    sessionCommitSchema,
    ["posts:read", "posts:write", "posts:validate"],
    (input) => commitEditor(context.userId, input),
  );
  tool(
    "validate_post_editor_session",
    "Check the current editor against platform rules",
    sessionValidationSchema,
    ["posts:read", "posts:validate"],
    (input) => validateEditor(context.userId, input),
  );
  registerMeasuredTool(
    context,
    server,
    "read_post_editor_options",
    {
      title: "Post editor options",
      description: "Read scheduling slots or platform settings for the post editor.",
      inputSchema: z.object({
        operation: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("boards"), accountId: z.string().min(1), workspaceId: mcpWorkspaceId }),
          z.object({ kind: z.literal("tiktok"), accountId: z.string().min(1), workspaceId: mcpWorkspaceId }),
          z.object({
            kind: z.literal("schedule"),
            timeZone: timeZoneSchema,
            excludePostId: z.string().min(1).optional(),
          }),
        ]),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      _meta: { ui: { visibility: ["app"] }, securitySchemes: [{ type: "oauth2", scopes: ["posts:read"] }] },
    },
    async ({ operation: input }) => {
      try {
        await guard(input.kind === "schedule" ? ["posts:read"] : ["posts:read", "accounts:read"]);
        let options: Record<string, unknown>;
        if (input.kind === "schedule")
          options = await getEditorScheduleSlots(context.userId, input.timeZone, input.excludePostId);
        else {
          const scope = await resolveMcpWorkspace(context, input.workspaceId);
          options =
            input.kind === "boards"
              ? { boards: await listPinterestBoards(scope.userId, input.accountId, scope.workspaceId) }
              : { creatorInfo: await getAccountTikTokCreatorInfo(scope.userId, input.accountId, scope.workspaceId) };
        }
        return { content: [{ type: "text", text: "Post editor options" }], structuredContent: options };
      } catch (error) {
        return errorResult(error, context);
      }
    },
  );
  tool(
    "read_simplepost_settings",
    "Read publishing preferences",
    z.object({}),
    ["posts:read"],
    async () => {
      const preferences = await readPublishingPreferences(context.userId);
      return {
        schema: {
          type: "object",
          properties: {
            timeZone: {
              type: "string",
              title: "Timezone",
              description: "IANA timezone, for example Europe/Berlin. Existing scheduled instants are unchanged.",
            },
            calendarView: { type: "string", title: "Calendar view", enum: ["day", "week", "month"] },
          },
        },
        values: { timeZone: preferences.timeZone, calendarView: preferences.calendarView },
      };
    },
    { ui: { visibility: ["app"] } },
    z.object({ schema: z.record(z.string(), z.unknown()), values: z.record(z.string(), z.unknown()) }),
  );
  tool(
    "update_simplepost_settings",
    "Update publishing preferences",
    z.object({ set: publishingSettingsSchema }),
    ["posts:write"],
    async ({ set }) => ({ values: await updatePublishingPreferences(context.userId, set) }),
    { ui: { visibility: ["model", "app"] } },
  );
  server.server.registerCapabilities({
    extensions: {
      "openai/settings": { readTool: "read_simplepost_settings", updateTool: "update_simplepost_settings" },
    },
  });
}
