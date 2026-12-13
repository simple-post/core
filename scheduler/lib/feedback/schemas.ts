import * as z from "zod";

import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_COMMENT_MAX,
  FEEDBACK_PROMPT_KEYS,
  FEEDBACK_RATINGS,
  MCP_FEEDBACK_MESSAGE_MAX,
} from "./prompts";

/** Remove control characters except line breaks and tabs, normalize newlines and trim. */
export function cleanFeedbackText(value: string): string {
  return (
    value
      .replaceAll(/\r\n?/g, "\n")
      // eslint-disable-next-line no-control-regex -- stripping control characters is the point.
      .replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g, "")
      .trim()
  );
}

const shortText = (max: number) =>
  z
    .string()
    .transform((value) => cleanFeedbackText(value).slice(0, max))
    .pipe(z.string().max(max));

/**
 * Context a client may attach. Everything is optional and short. Post content
 * is not a context field: agents opt in explicitly through submit_feedback.
 */
export const feedbackContextSchema = z
  .object({
    screen: shortText(80).optional(),
    objectId: shortText(80).optional(),
    errorCode: shortText(80).optional(),
    platform: shortText(40).optional(),
    appVersion: shortText(40).optional(),
    clientPlatform: z.enum(["web", "ios", "android", "agent"]).optional(),
    locale: shortText(20).optional(),
    tool: shortText(80).optional(),
  })
  .strip();
export type FeedbackContext = z.infer<typeof feedbackContextSchema>;

export const feedbackCommentSchema = z
  .string()
  .transform(cleanFeedbackText)
  .pipe(z.string().max(FEEDBACK_COMMENT_MAX, `Keep feedback under ${FEEDBACK_COMMENT_MAX} characters.`));

/** POST /api/v1/feedback from the web app and native clients. */
export const submitFeedbackSchema = z
  .object({
    source: z.enum(["in_app_prompt", "support_form"]).default("in_app_prompt"),
    promptKey: z.enum(FEEDBACK_PROMPT_KEYS).optional(),
    rating: z.enum(FEEDBACK_RATINGS).optional(),
    category: z.enum(FEEDBACK_CATEGORIES).optional(),
    issues: z
      .array(z.string().regex(/^[a-z0-9_]{1,40}$/))
      .max(12)
      .default([])
      .transform((issues) => [...new Set(issues)]),
    comment: feedbackCommentSchema.optional(),
    context: feedbackContextSchema.optional(),
  })
  .refine((input) => input.source !== "in_app_prompt" || input.promptKey, {
    message: "promptKey is required for prompt answers",
    path: ["promptKey"],
  })
  .refine((input) => input.rating || input.category || input.issues.length > 0 || input.comment, {
    message: "Send a rating, an issue or a comment.",
  });
export type SubmitFeedbackInput = z.infer<typeof submitFeedbackSchema>;

/** MCP submit_feedback input. The tool description carries the approval rule. */
export const mcpSubmitFeedbackSchema = z.object({
  category: z.enum(FEEDBACK_CATEGORIES).describe("What kind of feedback this is."),
  message: z
    .string()
    .min(1)
    .max(MCP_FEEDBACK_MESSAGE_MAX)
    .describe(
      "The exact feedback text the user approved, in their words where possible. Leave out post content unless include_content is true.",
    ),
  context: z
    .object({
      tool: z.string().max(80).optional().describe("SimplePost tool involved, for example create_post."),
      error_code: z.string().max(80).optional().describe("Returned error code, for example MEDIA_TOO_LARGE."),
      platform: z.string().max(40).optional().describe("Platform involved, for example instagram or mastodon."),
    })
    .optional(),
  include_content: z
    .boolean()
    .default(false)
    .describe("True only when the user agreed to share the post text with the SimplePost team."),
  post_content: z
    .string()
    .max(MCP_FEEDBACK_MESSAGE_MAX)
    .optional()
    .describe("The post text, sent only when include_content is true. Ignored otherwise."),
});
export type McpSubmitFeedbackInput = z.infer<typeof mcpSubmitFeedbackSchema>;
