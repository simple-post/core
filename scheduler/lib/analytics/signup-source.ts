/** Answers to the optional "How did you hear about SimplePost?" question, stored on the account. */
export const SIGNUP_SOURCES = [
  "ai_assistant",
  "search",
  "social_media",
  "recommendation",
  "article_or_video",
  "ad",
  "other",
] as const;
export type SignupSource = (typeof SIGNUP_SOURCES)[number];

/** Stored when someone declines, so the question does not return. */
export const SIGNUP_SOURCE_SKIPPED = "skipped";
export type SignupSourceAnswer = SignupSource | typeof SIGNUP_SOURCE_SKIPPED;

export function isSignupSourceAnswer(value: unknown): value is SignupSourceAnswer {
  return value === SIGNUP_SOURCE_SKIPPED || (SIGNUP_SOURCES as readonly unknown[]).includes(value);
}

/** Only recent accounts are asked: later, people no longer remember. */
const ASK_FOR_MS = 30 * 86_400_000;
export function canAnswerSignupSource(createdAt: Date, now = new Date()): boolean {
  return now.getTime() - createdAt.getTime() < ASK_FOR_MS;
}
