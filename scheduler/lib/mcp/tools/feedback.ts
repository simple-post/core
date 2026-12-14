import * as z from "zod";

import { FEEDBACK_CATEGORIES } from "@/lib/feedback/prompts";
import { cleanFeedbackText, mcpSubmitFeedbackSchema } from "@/lib/feedback/schemas";
import { submitAgentFeedback } from "@/lib/feedback/store";
import type { McpScope } from "@/lib/mcp/config";
import { registerMeasuredTool } from "@/lib/mcp/registration";
import { MCP_TOOL_ANNOTATIONS } from "@/lib/mcp/tool-annotations";
import { getWhatsNew, markWhatsNewSeen } from "@/lib/whats-new/store";

import type { McpToolAuthContext } from "../server";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";

export const SUBMIT_FEEDBACK_DESCRIPTION =
  "Send feedback to the SimplePost team: a bug, an idea, a missing feature such as an unsupported platform, something confusing, or praise. Only call this after you have shown the user the exact feedback text you will send and they explicitly approved it. Never call it on your own initiative. Leave out post content unless the user agreed to include it (include_content).";

export const WHATS_NEW_DESCRIPTION =
  "List SimplePost features released since the user last checked, with a one-line agentHint for each. Call it once when a SimplePost result reports whats_new_unseen above 0, after the user's request is done, and mention at most one relevant item. Calling it marks the items as seen for agents.";

const whatsNewInputSchema = z.object({
  since: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Only list features released after this ISO 8601 time. Omit to list what the user has not seen."),
});

const whatsNewOutputSchema = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      date: z.string(),
      title: z.string(),
      summary: z.string(),
      agentHint: z.string(),
      importance: z.enum(["minor", "normal", "major"]),
    }),
  ),
  whats_new_unseen: z.number().int(),
});

const submitFeedbackOutputSchema = z.object({
  id: z.string(),
  received: z.literal(true),
  category: z.enum(FEEDBACK_CATEGORIES),
  contentShared: z.boolean(),
});

/**
 * What's New and agent feedback. Like every other tool they are always listed
 * and check the grant when called: feedback is a message to the SimplePost
 * team, so it needs the write scope; news needs the read scope. Both stay
 * available after a trial ends and on team-only connections.
 */
export function registerFeedbackTools(
  server: McpServer,
  context: McpToolAuthContext,
  requireScope: (scope: McpScope) => void,
  onError: (error: unknown) => CallToolResult,
) {
  const meta = (scope: McpScope) => ({
    securitySchemes: [{ type: "oauth2" as const, scopes: [scope] }],
    ui: { visibility: ["model"] as "model"[] },
  });

  registerMeasuredTool(
    context,
    server,
    "whats_new",
    {
      title: MCP_TOOL_ANNOTATIONS.whats_new.title,
      description: WHATS_NEW_DESCRIPTION,
      inputSchema: whatsNewInputSchema,
      outputSchema: whatsNewOutputSchema,
      annotations: MCP_TOOL_ANNOTATIONS.whats_new,
      _meta: meta("posts:read"),
    },
    async (input) => {
      try {
        requireScope("posts:read");
        const since = input.since ? new Date(input.since) : undefined;
        const result = await getWhatsNew(context.userId, { surface: "agent", since, locale: context.uiLocale });
        const entries = result.entries
          .filter((entry) => since || entry.unseen)
          .map(({ unseen: _unseen, ...entry }) => entry);
        await markWhatsNewSeen(context.userId, "agent");
        const structured = { entries, whats_new_unseen: 0 };
        return {
          structuredContent: structured,
          content: [
            {
              type: "text",
              text:
                entries.length === 0
                  ? "No new SimplePost features since the last check."
                  : entries.map((entry) => `- ${entry.date} ${entry.title}: ${entry.agentHint}`).join("\n"),
            },
          ],
        };
      } catch (error) {
        return onError(error);
      }
    },
  );

  registerMeasuredTool(
    context,
    server,
    "submit_feedback",
    {
      title: MCP_TOOL_ANNOTATIONS.submit_feedback.title,
      description: SUBMIT_FEEDBACK_DESCRIPTION,
      inputSchema: mcpSubmitFeedbackSchema,
      outputSchema: submitFeedbackOutputSchema,
      annotations: MCP_TOOL_ANNOTATIONS.submit_feedback,
      _meta: meta("posts:write"),
    },
    async (input) => {
      try {
        requireScope("posts:write");
        const message = cleanFeedbackText(input.message);
        const postContent = input.include_content && input.post_content ? cleanFeedbackText(input.post_content) : "";
        const ctx = input.context;
        const feedback = await submitAgentFeedback(context.userId, {
          category: input.category,
          message,
          context: {
            ...(ctx?.tool && { tool: cleanFeedbackText(ctx.tool) }),
            ...(ctx?.error_code && { errorCode: cleanFeedbackText(ctx.error_code) }),
            ...(ctx?.platform && { platform: cleanFeedbackText(ctx.platform) }),
            ...(context.uiLocale && { locale: context.uiLocale }),
            ...(context.clientId && { client: context.clientId.slice(0, 80) }),
          },
          postContent: postContent || undefined,
        });
        const result = {
          id: feedback.id,
          received: true as const,
          category: input.category,
          contentShared: Boolean(postContent),
        };
        return {
          structuredContent: result,
          content: [
            { type: "text", text: "Sent to the SimplePost team. Thank the user; no follow-up call is needed." },
          ],
        };
      } catch (error) {
        return onError(error);
      }
    },
  );
}
