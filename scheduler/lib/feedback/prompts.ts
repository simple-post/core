import { appSettings } from "@/lib/config/runtime";
import { ALL_SOCIAL_PLATFORMS } from "@/components/visual/platforms";

/**
 * Typed registry of in-app feedback prompts. Shared by the server rules, the
 * web prompt card and (through the eligibility API) native clients. Question
 * and button text is rendered by each client from its own catalog; the API
 * returns the stable IDs below.
 */
export const FEEDBACK_RATINGS = ["GOOD", "OKAY", "BAD"] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];

export const FEEDBACK_CATEGORIES = ["bug", "idea", "missing_feature", "confusing", "praise", "other"] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FEEDBACK_SOURCES = ["in_app_prompt", "mcp", "support_form"] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];

export const FEEDBACK_PROMPT_KEYS = [
  "platforms_first_visit",
  "platform_connect_failed",
  "first_post_scheduled",
  "first_publish_result",
  "publish_failed",
  "planning_view",
] as const;
export type FeedbackPromptKey = (typeof FEEDBACK_PROMPT_KEYS)[number];

/** Where a web or native client may ask for a prompt. Prompts never appear on public pages. */
export type FeedbackSurface = "accounts" | "dashboard" | "post";

export interface FeedbackAnswer {
  rating: FeedbackRating;
  /** Positive answers close with a thank-you; the others open issue chips and a comment. */
  positive: boolean;
  /** Stable label ID for clients. */
  label: string;
}

export interface FeedbackPromptDefinition {
  key: FeedbackPromptKey;
  surface: FeedbackSurface;
  /** What earns the prompt: a first visit, a success moment, an error, or the user's own action. */
  trigger: "first_visit" | "success" | "error" | "user_initiated";
  answers: readonly FeedbackAnswer[];
  /** Issue chip IDs offered after a negative answer. "other" always comes last. */
  issues: readonly string[];
  /** Re-ask 90 days after an answer instead of never asking again. */
  recurring?: boolean;
  /** Share of eligible users asked in each 90-day cycle. */
  sampleRate?: number;
  /** Shown inline because the user asked to report something: no global cooldown, session limit or answered rule. */
  userInitiated?: boolean;
  /** May appear during a brand-new user's first two minutes. */
  allowForNewUsers?: boolean;
}

/** Widely used networks SimplePost cannot post to yet, used as chips on the "missing a platform?" prompt. */
const PLATFORM_WISHLIST = [
  { id: "mastodon", name: "Mastodon" },
  { id: "reddit", name: "Reddit" },
  { id: "google_business", name: "Google Business Profile" },
  { id: "snapchat", name: "Snapchat" },
  { id: "discord", name: "Discord" },
  { id: "tumblr", name: "Tumblr" },
  { id: "whatsapp", name: "WhatsApp Channels" },
  { id: "medium", name: "Medium" },
] as const;

/** Derived from the supported list, so a platform disappears from the chips as soon as it ships. */
export const UNSUPPORTED_PLATFORM_CHIPS: ReadonlyArray<{ id: string; name: string }> = PLATFORM_WISHLIST.filter(
  ({ id }) => !ALL_SOCIAL_PLATFORMS.some((platform) => platform.id === id),
).slice(0, 7);

const yesNo = (yes: string, no: string): readonly FeedbackAnswer[] => [
  { rating: "GOOD", positive: true, label: yes },
  { rating: "BAD", positive: false, label: no },
];

export const FEEDBACK_PROMPTS: Record<FeedbackPromptKey, FeedbackPromptDefinition> = {
  platforms_first_visit: {
    key: "platforms_first_visit",
    surface: "accounts",
    trigger: "first_visit",
    allowForNewUsers: true,
    // "Yes, tell us which" opens the chips, so it is the non-positive answer here.
    answers: [
      { rating: "BAD", positive: false, label: "missing_yes" },
      { rating: "GOOD", positive: true, label: "all_good" },
    ],
    issues: [...UNSUPPORTED_PLATFORM_CHIPS.map(({ id }) => id), "other"],
  },
  platform_connect_failed: {
    key: "platform_connect_failed",
    surface: "accounts",
    trigger: "error",
    answers: [{ rating: "BAD", positive: false, label: "report" }],
    issues: ["permissions_screen", "wrong_account", "error_page", "hung", "other"],
  },
  first_post_scheduled: {
    key: "first_post_scheduled",
    surface: "dashboard",
    trigger: "success",
    answers: yesNo("thumbs_up", "thumbs_down"),
    issues: ["time_zones", "calendar", "too_many_steps", "missing_options", "other"],
  },
  first_publish_result: {
    key: "first_publish_result",
    surface: "dashboard",
    trigger: "success",
    answers: yesNo("yes", "not_quite"),
    issues: ["formatting", "media", "link_preview", "hashtags_mentions", "other"],
  },
  publish_failed: {
    key: "publish_failed",
    surface: "post",
    trigger: "user_initiated",
    userInitiated: true,
    answers: [{ rating: "BAD", positive: false, label: "report" }],
    issues: [],
  },
  planning_view: {
    key: "planning_view",
    surface: "dashboard",
    trigger: "success",
    recurring: true,
    sampleRate: 0.3,
    answers: [
      { rating: "GOOD", positive: true, label: "great" },
      { rating: "OKAY", positive: false, label: "okay" },
      { rating: "BAD", positive: false, label: "not_good" },
    ],
    issues: ["hard_to_see_week", "rescheduling_clunky", "missing_bulk_actions", "other"],
  },
};

export function isFeedbackPromptKey(value: unknown): value is FeedbackPromptKey {
  return typeof value === "string" && (FEEDBACK_PROMPT_KEYS as readonly string[]).includes(value);
}

/** `FEEDBACK_PROMPTS_DISABLED=key1,key2` turns individual prompts off without a deploy of new code. */
export function disabledFeedbackPrompts(value = appSettings.FEEDBACK_PROMPTS_DISABLED): Set<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((key) => key.trim())
      .filter(Boolean),
  );
}

export const FEEDBACK_COMMENT_MAX = 600;
export const MCP_FEEDBACK_MESSAGE_MAX = 2000;
