import { ALL_SOCIAL_PLATFORMS } from "@/lib/config";
import {
  DISMISS_COOLDOWN_MS,
  evaluatePromptEligibility,
  GLOBAL_PROMPT_COOLDOWN_MS,
  RECURRING_INTERVAL_MS,
  sampleBucket,
  type EligibilityInput,
} from "@/lib/feedback/eligibility";
import { disabledFeedbackPrompts, FEEDBACK_PROMPTS, UNSUPPORTED_PLATFORM_CHIPS } from "@/lib/feedback/prompts";

const DAY = 86_400_000;
const now = new Date("2026-12-13T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

function input(overrides: Partial<EligibilityInput> = {}): EligibilityInput {
  return {
    userId: "user-1",
    promptKey: "first_post_scheduled",
    now,
    userCreatedAt: ago(30 * DAY),
    lastFeedbackPromptAt: null,
    state: null,
    triggered: true,
    disabledKeys: new Set(),
    sample: () => 0,
    ...overrides,
  };
}
const state = (values: Partial<NonNullable<EligibilityInput["state"]>>) => ({
  shownCount: 1,
  lastShownAt: null,
  answeredAt: null,
  dismissedAt: null,
  ...values,
});

it("shows a triggered prompt to an established user", () => {
  expect(evaluatePromptEligibility(input())).toEqual({ eligible: true });
});

it("needs the server-side trigger and respects FEEDBACK_PROMPTS_DISABLED", () => {
  expect(evaluatePromptEligibility(input({ triggered: false }))).toEqual({ eligible: false, reason: "no_trigger" });
  const disabledKeys = disabledFeedbackPrompts(" planning_view, first_post_scheduled ,");
  expect(disabledKeys).toEqual(new Set(["planning_view", "first_post_scheduled"]));
  expect(evaluatePromptEligibility(input({ disabledKeys }))).toEqual({ eligible: false, reason: "disabled" });
  expect(
    evaluatePromptEligibility(input({ promptKey: "publish_failed", disabledKeys: new Set(["publish_failed"]) })),
  ).toMatchObject({ reason: "disabled" });
  expect(evaluatePromptEligibility(input({ disabledKeys: disabledFeedbackPrompts("all") }))).toMatchObject({
    reason: "disabled",
  });
});

it("keeps quiet in a user's first two minutes, except for the first-visit platform question", () => {
  const fresh = { userCreatedAt: ago(60_000) };
  expect(evaluatePromptEligibility(input(fresh))).toEqual({ eligible: false, reason: "new_user" });
  expect(evaluatePromptEligibility(input({ ...fresh, promptKey: "platforms_first_visit" }))).toEqual({
    eligible: true,
  });
  expect(evaluatePromptEligibility(input({ userCreatedAt: ago(3 * 60_000) }))).toEqual({ eligible: true });
});

it("allows one prompt per user per seven days across all keys", () => {
  expect(evaluatePromptEligibility(input({ lastFeedbackPromptAt: ago(GLOBAL_PROMPT_COOLDOWN_MS - 1) }))).toEqual({
    eligible: false,
    reason: "global_cooldown",
  });
  expect(
    evaluatePromptEligibility(input({ promptKey: "planning_view", lastFeedbackPromptAt: ago(2 * DAY) })),
  ).toMatchObject({ reason: "global_cooldown" });
  expect(evaluatePromptEligibility(input({ lastFeedbackPromptAt: ago(GLOBAL_PROMPT_COOLDOWN_MS + 1) }))).toEqual({
    eligible: true,
  });
});

it("stays away for 60 days after a dismissal or an ignored prompt", () => {
  expect(
    evaluatePromptEligibility(input({ state: state({ lastShownAt: ago(10 * DAY), dismissedAt: ago(10 * DAY) }) })),
  ).toEqual({ eligible: false, reason: "dismissed" });
  expect(evaluatePromptEligibility(input({ state: state({ lastShownAt: ago(20 * DAY) }) }))).toMatchObject({
    reason: "dismissed",
  });
  expect(
    evaluatePromptEligibility(
      input({
        state: state({ lastShownAt: ago(DISMISS_COOLDOWN_MS + DAY), dismissedAt: ago(DISMISS_COOLDOWN_MS + 1) }),
      }),
    ),
  ).toEqual({ eligible: true });
});

it("never asks an answered prompt again", () => {
  expect(
    evaluatePromptEligibility(input({ state: state({ lastShownAt: ago(400 * DAY), answeredAt: ago(400 * DAY) }) })),
  ).toEqual({ eligible: false, reason: "answered" });
});

it("re-asks recurring prompts 90 days after an answer", () => {
  const recurring = { promptKey: "planning_view" as const };
  expect(
    evaluatePromptEligibility(
      input({ ...recurring, state: state({ lastShownAt: ago(89 * DAY), answeredAt: ago(89 * DAY) }) }),
    ),
  ).toEqual({ eligible: false, reason: "recurring_wait" });
  expect(
    evaluatePromptEligibility(
      input({
        ...recurring,
        state: state({ lastShownAt: ago(RECURRING_INTERVAL_MS + DAY), answeredAt: ago(RECURRING_INTERVAL_MS + 1) }),
      }),
    ),
  ).toEqual({ eligible: true });
  // Shown again after the answer and ignored: quiet for the dismiss period.
  expect(
    evaluatePromptEligibility(
      input({ ...recurring, state: state({ lastShownAt: ago(5 * DAY), answeredAt: ago(120 * DAY) }) }),
    ),
  ).toMatchObject({ reason: "dismissed" });
});

it("samples recurring prompts deterministically per user and cycle", () => {
  expect(FEEDBACK_PROMPTS.planning_view.sampleRate).toBe(0.3);
  const seeds: string[] = [];
  const sample = (seed: string) => {
    seeds.push(seed);
    return 0.5;
  };
  expect(evaluatePromptEligibility(input({ promptKey: "planning_view", sample }))).toEqual({
    eligible: false,
    reason: "not_sampled",
  });
  expect(evaluatePromptEligibility(input({ promptKey: "planning_view", sample: () => 0.29 }))).toEqual({
    eligible: true,
  });
  // Prompts without a sample rate never consult the sampler.
  evaluatePromptEligibility(input({ sample }));
  expect(seeds).toHaveLength(1);
  expect(seeds[0]).toMatch(/^user-1:planning_view:w\d+$/);
  expect(sampleBucket(seeds[0])).toBe(sampleBucket(seeds[0]));
  const buckets = Array.from({ length: 2000 }, (_, index) => sampleBucket(`user-${index}:planning_view:w1`));
  const share = buckets.filter((bucket) => bucket < 0.3).length / buckets.length;
  expect(share).toBeGreaterThan(0.25);
  expect(share).toBeLessThan(0.35);
});

it("lets the user-initiated failure report skip the cooldowns but honor No thanks", () => {
  const report = { promptKey: "publish_failed" as const, userCreatedAt: ago(30_000), lastFeedbackPromptAt: ago(DAY) };
  expect(
    evaluatePromptEligibility(input({ ...report, state: state({ answeredAt: ago(DAY), lastShownAt: ago(DAY) }) })),
  ).toEqual({ eligible: true });
  expect(evaluatePromptEligibility(input({ ...report, state: state({ dismissedAt: ago(DAY) }) }))).toEqual({
    eligible: false,
    reason: "dismissed",
  });
});

it("derives the missing-platform chips from the supported list", () => {
  const supported = new Set(ALL_SOCIAL_PLATFORMS.map((platform) => platform.id));
  expect(UNSUPPORTED_PLATFORM_CHIPS.length).toBeGreaterThan(2);
  for (const chip of UNSUPPORTED_PLATFORM_CHIPS) expect(supported.has(chip.id)).toBe(false);
  expect(FEEDBACK_PROMPTS.platforms_first_visit.issues.at(-1)).toBe("other");
  for (const definition of Object.values(FEEDBACK_PROMPTS)) {
    expect(definition.answers.length).toBeGreaterThanOrEqual(1);
    expect(definition.answers.length).toBeLessThanOrEqual(3);
  }
});
