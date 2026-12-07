import { recordFunnelEvent } from "./events";

/**
 * First-post funnel steps that the activation milestones cannot tell apart. Saved drafts,
 * previews, schedules and publish-now requests are kept once per account, step and interface.
 * The publish itself stays in activation_milestone.firstPostPublishedAt, which every path sets.
 */
export type PostStep = "draft_saved" | "previewed" | "scheduled" | "publish_requested";
/** Where the person acted: an assistant chat over MCP, the web app, the CLI or the HTTP API. */
export type PostInterface = "chat" | "web" | "cli" | "api";

export const PREVIEW_TOOLS = new Set(["preview_post", "show_post_preview", "open_post_editor"]);

export function sessionInterface(session: { session?: { token?: string | null } | null }): PostInterface {
  const token = session.session?.token;
  if (token === "mcp") return "chat";
  if (token === "cli") return "cli";
  if (token === "api_key") return "api";
  return "web";
}

export function postStepForMode(mode: "now" | "schedule" | "draft"): PostStep {
  return mode === "now" ? "publish_requested" : mode === "schedule" ? "scheduled" : "draft_saved";
}

export async function recordPostStep(userId: string, step: PostStep, postInterface: PostInterface): Promise<void> {
  await recordFunnelEvent(userId, "post_step", {
    key: `${userId}:${step}:${postInterface}`,
    channel: postInterface === "chat" ? "mcp" : postInterface === "web" ? "web" : "api",
    properties: { step, interface: postInterface },
  });
}
