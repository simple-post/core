import type { ToolAnnotations } from "@modelcontextprotocol/server";

export const MCP_TOOL_HINT_KEYS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;

export type McpToolHintKey = (typeof MCP_TOOL_HINT_KEYS)[number];

export const MCP_TOOL_ANNOTATIONS = {
  list_accounts: {
    title: "List connected SimplePost accounts",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  lookup_mention_candidates: {
    title: "Find people and Pages to tag",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  get_tiktok_creator_info: {
    title: "Get TikTok creator posting settings",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  upload_media: {
    title: "Upload media to SimplePost",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  validate_post: {
    title: "Validate a SimplePost draft",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  preview_post: {
    title: "Preview a SimplePost draft",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  show_post_preview: {
    title: "Show a SimplePost preview",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  record_threads_schedule: {
    title: "Record a Threads calendar placeholder",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  reply_to_post: {
    title: "Reply to a Threads post",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  create_post: {
    title: "Create or publish a SimplePost post",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  inspect_posts: {
    title: "Inspect SimplePost posts",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  get_schedule: {
    title: "Get the SimplePost schedule",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  refresh_analytics: {
    title: "Refresh analytics",
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: false,
  },
  get_analytics_summary: {
    title: "Get a SimplePost analytics summary",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  list_post_analytics: {
    title: "Rank SimplePost posts by performance",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  get_post_analytics: {
    title: "Get analytics for SimplePost posts",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  get_account_analytics: {
    title: "Get SimplePost account analytics",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  show_schedule: {
    title: "Show the SimplePost schedule",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  update_scheduled_post: {
    title: "Update a scheduled SimplePost post",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  discard_scheduled_post: {
    title: "Discard a scheduled SimplePost post",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  whats_new: {
    title: "See what's new in SimplePost",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  submit_feedback: {
    title: "Send feedback to the SimplePost team",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
} as const satisfies Record<string, ToolAnnotations>;

export type McpToolName = keyof typeof MCP_TOOL_ANNOTATIONS;
