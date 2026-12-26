import { randomUUID } from "node:crypto";

import {
  registerAppTool,
  type McpUiAppToolConfig,
  type ZodRawShape,
  type LegacyToolCallback,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";

import { recordFunnelEvent } from "@/lib/analytics/events";
import { measureMcpTool } from "@/lib/analytics/tool-measurement";
import { withErrorContext } from "@/lib/error-reporting";
import { createServerCopy, serverMessage } from "@/lib/i18n/server";
import { localizeStandardSchema } from "@/lib/i18n/standard-schema";
import { mcpUiTranslation, withMcpUiTranslation } from "@/lib/mcp/locale";
import { toMcpErrorDiagnostic } from "@/lib/mcp/tool-errors";
import { PHOTO_VIDEO_TOOLS } from "@/lib/photo-video/access";
import { ApiError, PaymentRequiredError } from "@/lib/utils/errors";

import { filterMcpTargets, youtubeMcpHint, youtubeMcpNotice, youtubeWebAppLink } from "./youtube-access";

import type {
  CallToolResult,
  InputRequiredResult,
  McpServer,
  StandardSchemaWithJSON,
  ServerContext,
  ToolCallback,
  RegisteredTool,
} from "@modelcontextprotocol/server";

type Result = CallToolResult | InputRequiredResult;
type Server = Pick<McpServer, "registerTool">;
type ToolAccess = {
  userId: string;
  readOnly?: boolean;
  teamOnly?: boolean;
  videoOnly?: boolean;
  instagramAdvanced?: boolean;
};
// Shopping is hidden from tool instructions without access. Saved tags stay readable and are kept on updates.
const SHOPPING_FIELDS = new Set(["productTags"]);
const PERSONAL_TRIAL_READS = new Set([
  "open_simplepost_workspace",
  "get_simplepost_workspace",
  "list_inbox_items",
  "get_feed_status",
]);
const SAVED_DATA_TOOLS = new Set([
  "list_accounts",
  "inspect_posts",
  "get_schedule",
  "show_schedule",
  "show_post_preview",
  "get_analytics_summary",
  "list_post_analytics",
  "get_post_analytics",
  "get_account_analytics",
  "get_posting_slots",
  "list_post_categories",
  "list_workspaces",
  "get_team_workspace",
  "get_workspace_connections",
  "read_workspace_file",
  // News and feedback stay available after a trial ends; feedback from people who left matters most.
  "whats_new",
  "submit_feedback",
]);
/** Preserve the SDK's schema-derived callbacks and forward both supported schema forms unchanged. */
export function registerMeasuredTool<Input extends StandardSchemaWithJSON, Output extends StandardSchemaWithJSON>(
  context: ToolAccess,
  server: Server,
  name: string,
  config: McpUiAppToolConfig & { inputSchema: Input; outputSchema?: Output },
  callback: (input: StandardSchemaWithJSON.InferOutput<Input>, ctx: ServerContext) => Result | Promise<Result>,
): RegisteredTool;
export function registerMeasuredTool<
  Input extends ZodRawShape,
  Output extends ZodRawShape | StandardSchemaWithJSON | undefined = undefined,
>(
  context: ToolAccess,
  server: Server,
  name: string,
  config: McpUiAppToolConfig & { inputSchema: Input; outputSchema?: Output },
  callback: LegacyToolCallback<Input>,
): RegisteredTool;
export function registerMeasuredTool(
  context: ToolAccess,
  server: Server,
  name: string,
  config: McpUiAppToolConfig,
  callback: (input: never, ctx: ServerContext) => Result | Promise<Result>,
): RegisteredTool {
  const locale = mcpUiTranslation().locale;
  const copy = createServerCopy(locale);
  // Preserve schema inference and SDK validation while measuring calls and
  // enforcing the narrow saved-data exception for expired trials.
  const measure =
    name === "get_photo_video"
      ? <T>(run: () => T) => run()
      : (run: () => Result | Promise<Result>) => measureMcpTool(context, name, async () => run());
  const measured = (input: never, ctx: ServerContext) =>
    measure(() =>
      withMcpUiTranslation(
        ctx,
        async () => {
          if (
            context.readOnly &&
            !(
              name === "lookup_mention_candidates" &&
              context.teamOnly &&
              (input as { workspaceId?: string }).workspaceId
            ) &&
            !PHOTO_VIDEO_TOOLS.has(name) &&
            (context.teamOnly || context.videoOnly || !PERSONAL_TRIAL_READS.has(name)) &&
            (!SAVED_DATA_TOOLS.has(name) || (name === "show_post_preview" && !(input as { postId?: string }).postId))
          ) {
            await recordFunnelEvent(context.userId, "billing_denied", {
              key: `${context.userId}:${name}:${new Date().toISOString().slice(0, 10)}`,
              properties: { reason: "trial_expired", method: name },
            });
            const diagnostic = {
              ...toMcpErrorDiagnostic(
                new PaymentRequiredError(
                  serverMessage(
                    "Your trial has ended. Saved posts, accounts and the calendar are still viewable. Creating or changing posts requires an active plan in SimplePost.",
                  ),
                ),
              ),
              supportId: randomUUID(),
            };
            return {
              isError: true,
              content: [
                {
                  type: "text" as const,
                  text: `${mcpUiTranslation().t("mcpTrialExpired")}\nSIMPLEPOST_ERROR ${JSON.stringify(diagnostic)}`,
                },
              ],
              _meta: { "simplepost/retryable": false, "simplepost/error": diagnostic },
            };
          }
          return withErrorContext(
            { toolName: name, area: "mcp.tool", userId: context.userId, surface: "mcp" },
            async () => {
              const webAppLink = () => {
                const { postId, workspaceId, command } = input as {
                  postId?: string;
                  workspaceId?: string;
                  command?: { postId?: string };
                };
                const id = postId ?? command?.postId;
                return id ? [{ type: "text" as const, text: youtubeWebAppLink(id, workspaceId) }] : [];
              };
              try {
                const skipped = await filterMcpTargets(context.userId, name, input);
                const result = await callback(input, ctx);
                if (skipped && Array.isArray(result.content) && !result.isError) {
                  const saved = (result.structuredContent as { post?: { id?: string } } | undefined)?.post?.id;
                  const text = saved ? `${youtubeMcpHint}\n${youtubeWebAppLink(saved)}` : youtubeMcpHint;
                  result.content.push({ type: "text", text });
                }
                const failure = result._meta?.["simplepost/error"] as { code?: string } | undefined;
                if (failure?.code === "YOUTUBE_NOT_SUPPORTED" && Array.isArray(result.content))
                  result.content.push(...webAppLink());
                return result;
              } catch (error) {
                if (!(error instanceof ApiError && error.code === "YOUTUBE_NOT_SUPPORTED")) throw error;
                return { isError: true, content: [{ type: "text" as const, text: youtubeMcpNotice }, ...webAppLink()] };
              }
            },
          );
        },
        locale,
      ),
    );
  return registerAppTool(
    server,
    name,
    {
      ...config,
      ...(config.title ? { title: copy(config.title) } : {}),
      ...(config.description ? { description: copy(config.description) } : {}),
      inputSchema: localizeStandardSchema(
        config.inputSchema && "~standard" in config.inputSchema
          ? (config.inputSchema as StandardSchemaWithJSON)
          : z.object((config.inputSchema ?? {}) as z.ZodRawShape),
        copy,
        context.instagramAdvanced ? undefined : SHOPPING_FIELDS,
      ),
      ...(config.outputSchema
        ? {
            outputSchema: localizeStandardSchema(
              "~standard" in config.outputSchema
                ? (config.outputSchema as StandardSchemaWithJSON)
                : z.object(config.outputSchema as z.ZodRawShape),
              copy,
            ),
          }
        : {}),
    } as McpUiAppToolConfig & { inputSchema: StandardSchemaWithJSON; outputSchema?: StandardSchemaWithJSON },
    measured as ToolCallback<StandardSchemaWithJSON>,
  );
}
