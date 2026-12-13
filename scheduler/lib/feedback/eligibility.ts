import { createHash } from "node:crypto";

import { disabledFeedbackPrompts, FEEDBACK_PROMPTS, type FeedbackPromptKey } from "./prompts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** One prompt per user per week across every key. */
export const GLOBAL_PROMPT_COOLDOWN_MS = 7 * DAY;
/** A dismissed (or ignored) prompt stays away this long. */
export const DISMISS_COOLDOWN_MS = 60 * DAY;
/** Recurring prompts ask again this long after an answer. */
export const RECURRING_INTERVAL_MS = 90 * DAY;
/** Nobody is asked anything in their first minutes, except the first-visit "missing a platform?" question. */
export const NEW_USER_QUIET_MS = 2 * MINUTE;

export type IneligibleReason =
  | "disabled"
  | "new_user"
  | "global_cooldown"
  | "answered"
  | "recurring_wait"
  | "dismissed"
  | "not_sampled"
  | "no_trigger";

export interface PromptStateSnapshot {
  shownCount: number;
  lastShownAt: Date | null;
  answeredAt: Date | null;
  dismissedAt: Date | null;
}

export interface EligibilityInput {
  userId: string;
  promptKey: FeedbackPromptKey;
  now: Date;
  userCreatedAt: Date;
  lastFeedbackPromptAt: Date | null;
  state: PromptStateSnapshot | null;
  /** Whether the server-side trigger for this key holds (first scheduled post, fifth post, ...). */
  triggered: boolean;
  disabledKeys?: Set<string>;
  /** Deterministic 0–1 bucket for sampling. Injected by tests. */
  sample?: (seed: string) => number;
}

export type EligibilityResult = { eligible: true } | { eligible: false; reason: IneligibleReason };

/** Stable per user, key and cycle: reloading the page never re-rolls the dice. */
export function sampleBucket(seed: string): number {
  return createHash("sha256").update(seed).digest().readUInt32BE(0) / 0x1_00_00_00_00;
}

function after(a: Date | null, b: Date | null): boolean {
  return !!a && (!b || a > b);
}

/** Pure server rules behind `canShow`. Every branch is covered by tests/lib/feedback/eligibility.test.ts. */
export function evaluatePromptEligibility(input: EligibilityInput): EligibilityResult {
  const definition = FEEDBACK_PROMPTS[input.promptKey];
  const now = input.now.getTime();
  const state = input.state;
  const disabledKeys = input.disabledKeys ?? disabledFeedbackPrompts();
  if (disabledKeys.has("all") || disabledKeys.has(input.promptKey)) return no("disabled");
  if (!input.triggered) return no("no_trigger");

  if (definition.userInitiated) {
    // The user is looking at a failure and chose to see the report option. Only
    // an explicit "No thanks" quiets it, and only for the dismiss period.
    if (state?.dismissedAt && now - state.dismissedAt.getTime() < DISMISS_COOLDOWN_MS) return no("dismissed");
    return { eligible: true };
  }

  if (!definition.allowForNewUsers && now - input.userCreatedAt.getTime() < NEW_USER_QUIET_MS) return no("new_user");
  if (input.lastFeedbackPromptAt && now - input.lastFeedbackPromptAt.getTime() < GLOBAL_PROMPT_COOLDOWN_MS)
    return no("global_cooldown");

  if (state?.answeredAt) {
    if (!definition.recurring) return no("answered");
    if (now - state.answeredAt.getTime() < RECURRING_INTERVAL_MS) return no("recurring_wait");
  }
  // A prompt that was shown and then ignored counts as dismissed. An answer resets both.
  const quietSince = Math.max(
    ...[state?.dismissedAt ?? null, state?.lastShownAt ?? null]
      .filter((date): date is Date => after(date, state?.answeredAt ?? null))
      .map((date) => date.getTime()),
    Number.NEGATIVE_INFINITY,
  );
  if (now - quietSince < DISMISS_COOLDOWN_MS) return no("dismissed");

  if (definition.sampleRate !== undefined && definition.sampleRate < 1) {
    // Users who answered are re-drawn per answer; everyone else once per 90-day window.
    const cycle = state?.answeredAt ? `a${state.answeredAt.getTime()}` : `w${Math.floor(now / RECURRING_INTERVAL_MS)}`;
    const bucket = (input.sample ?? sampleBucket)(`${input.userId}:${input.promptKey}:${cycle}`);
    if (bucket >= definition.sampleRate) return no("not_sampled");
  }
  return { eligible: true };
}

function no(reason: IneligibleReason): EligibilityResult {
  return { eligible: false, reason };
}
