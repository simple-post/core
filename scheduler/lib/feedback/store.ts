import { Prisma } from "@prisma/client";

import { getPlatformName } from "@/components/visual/platforms";
import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { ApiError, NotFoundError } from "@/lib/utils/errors";

import { evaluatePromptEligibility, type EligibilityResult } from "./eligibility";
import { notifyOperatorOfFeedback } from "./notify";
import { FEEDBACK_PROMPTS, type FeedbackPromptKey, type FeedbackSource } from "./prompts";

import type { FeedbackContext, SubmitFeedbackInput } from "./schemas";

/** Submissions per user per hour. Web and native clients share one budget; agents have their own. */
export const FEEDBACK_SUBMIT_LIMIT = 20;
export const MCP_FEEDBACK_SUBMIT_LIMIT = 5;
const HOUR = 60 * 60_000;
/** A first publish becomes a "result" question on a later visit, not the moment it goes out. */
const PUBLISH_RESULT_DELAY_MS = 30 * 60_000;
const PLANNING_VIEW_THRESHOLD = 5;

export class FeedbackRateLimitError extends ApiError {
  constructor() {
    super(serverMessage("Too much feedback in a short time. Please try again later."), 429, "RATE_LIMITED");
    this.name = "FeedbackRateLimitError";
  }
}

export interface PromptRequestContext {
  /** Client signal that the user just finished scheduling, from the composer's redirect. */
  moment?: "post_scheduled";
  /** Platform the user tried to connect, when a connection failed. */
  platform?: string;
  /** Present when the client is showing a connection or publishing error. */
  errorCode?: string;
}

export interface PromptConfig {
  key: FeedbackPromptKey;
  answers: (typeof FEEDBACK_PROMPTS)[FeedbackPromptKey]["answers"];
  issues: readonly string[];
  /** Values for the question template, such as the platform name. */
  params: Record<string, string>;
}

/** Trigger facts the server can verify itself. Client-only moments are checked against stored data too. */
async function triggerFacts(
  userId: string,
  key: FeedbackPromptKey,
  request: PromptRequestContext,
  shownCount: number,
): Promise<{ triggered: boolean; params: Record<string, string> }> {
  switch (key) {
    case "platforms_first_visit": {
      return { triggered: shownCount === 0, params: {} };
    }
    case "platform_connect_failed": {
      const platform = request.platform ? getPlatformName(request.platform) : "";
      return { triggered: Boolean(request.errorCode), params: { platform } };
    }
    case "first_post_scheduled": {
      if (request.moment !== "post_scheduled") return { triggered: false, params: {} };
      const scheduled = await prisma.post.count({
        where: { userId, scheduledFor: { not: null }, status: { in: ["scheduled", "pending", "published"] } },
      });
      return { triggered: scheduled >= 1, params: {} };
    }
    case "first_publish_result": {
      const first = await prisma.post.findFirst({
        where: { userId, importedNativeAccountId: null, status: "published", publishedAt: { not: null } },
        orderBy: { publishedAt: "asc" },
        select: { publishedAt: true, accounts: { select: { platform: true }, take: 1 } },
      });
      const platform = first?.accounts[0]?.platform;
      return {
        triggered: Boolean(first?.publishedAt && Date.now() - first.publishedAt.getTime() >= PUBLISH_RESULT_DELAY_MS),
        params: { platform: platform ? getPlatformName(platform) : "" },
      };
    }
    case "publish_failed": {
      return { triggered: Boolean(request.errorCode), params: {} };
    }
    case "planning_view": {
      const scheduled = await prisma.post.count({ where: { userId, scheduledFor: { not: null } } });
      return { triggered: scheduled >= PLANNING_VIEW_THRESHOLD, params: {} };
    }
  }
}

/** Server-side `canShow(userId, promptKey)`: every rule lives here, clients only render. */
export async function canShow(
  userId: string,
  promptKey: FeedbackPromptKey,
  request: PromptRequestContext = {},
  now = new Date(),
): Promise<EligibilityResult & { params: Record<string, string> }> {
  const [user, state] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true, lastFeedbackPromptAt: true } }),
    prisma.feedbackPromptState.findUnique({ where: { userId_promptKey: { userId, promptKey } } }),
  ]);
  if (!user) throw new NotFoundError();
  const facts = await triggerFacts(userId, promptKey, request, state?.shownCount ?? 0);
  const result = evaluatePromptEligibility({
    userId,
    promptKey,
    now,
    userCreatedAt: user.createdAt,
    lastFeedbackPromptAt: user.lastFeedbackPromptAt,
    state,
    triggered: facts.triggered,
  });
  return { ...result, params: facts.params };
}

/** The first eligible prompt among the keys a screen can host, in the order the client lists them. */
export async function nextPrompt(
  userId: string,
  keys: FeedbackPromptKey[],
  request: PromptRequestContext = {},
): Promise<PromptConfig | null> {
  for (const key of keys) {
    const result = await canShow(userId, key, request);
    if (result.eligible) {
      const definition = FEEDBACK_PROMPTS[key];
      return { key, answers: definition.answers, issues: definition.issues, params: result.params };
    }
  }
  return null;
}

export async function recordPromptShown(userId: string, promptKey: FeedbackPromptKey, now = new Date()) {
  const userInitiated = FEEDBACK_PROMPTS[promptKey].userInitiated;
  await prisma.$transaction([
    prisma.feedbackPromptState.upsert({
      where: { userId_promptKey: { userId, promptKey } },
      create: { userId, promptKey, shownCount: 1, lastShownAt: now },
      update: { shownCount: { increment: 1 }, lastShownAt: now },
    }),
    // A report the user asked for does not use up the weekly prompt.
    ...(userInitiated ? [] : [prisma.user.update({ where: { id: userId }, data: { lastFeedbackPromptAt: now } })]),
  ]);
}

export async function recordPromptDismissed(userId: string, promptKey: FeedbackPromptKey, now = new Date()) {
  await prisma.feedbackPromptState.upsert({
    where: { userId_promptKey: { userId, promptKey } },
    create: { userId, promptKey, dismissedAt: now },
    update: { dismissedAt: now },
  });
}

async function assertUnderLimit(userId: string, source: FeedbackSource | "web", limit: number, now: Date) {
  const recent = await prisma.feedback.count({
    where: {
      userId,
      createdAt: { gt: new Date(now.getTime() - HOUR) },
      ...(source === "mcp" ? { source: "mcp" } : { source: { not: "mcp" } }),
    },
  });
  if (recent >= limit) throw new FeedbackRateLimitError();
}

export async function submitFeedback(
  userId: string,
  input: SubmitFeedbackInput,
  extraContext: FeedbackContext = {},
  now = new Date(),
): Promise<{ id: string }> {
  await assertUnderLimit(userId, "web", FEEDBACK_SUBMIT_LIMIT, now);
  const context = { ...input.context, ...extraContext };
  const feedback = await prisma.feedback.create({
    data: {
      userId,
      source: input.source,
      promptKey: input.promptKey ?? null,
      rating: input.rating ?? null,
      category: input.category ?? null,
      issues: input.issues,
      comment: input.comment || null,
      context: Object.keys(context).length > 0 ? (context as Prisma.InputJsonObject) : Prisma.DbNull,
      createdAt: now,
    },
    select: { id: true },
  });
  if (input.promptKey) {
    await prisma.feedbackPromptState.upsert({
      where: { userId_promptKey: { userId, promptKey: input.promptKey } },
      create: { userId, promptKey: input.promptKey, answeredAt: now },
      update: { answeredAt: now },
    });
  }
  notifyOperatorOfFeedback({ id: feedback.id, ...input, context });
  return feedback;
}

export interface AgentFeedbackInput {
  category: string;
  message: string;
  /** Tool, error code, platform, locale and the OAuth client. Never post content. */
  context?: Record<string, string>;
  /** Stored only when the user agreed to share it. */
  postContent?: string;
}

export async function submitAgentFeedback(userId: string, input: AgentFeedbackInput, now = new Date()) {
  await assertUnderLimit(userId, "mcp", MCP_FEEDBACK_SUBMIT_LIMIT, now);
  const context = {
    ...input.context,
    clientPlatform: "agent" as const,
    ...(input.postContent ? { postContent: input.postContent, contentShared: true } : {}),
  };
  const feedback = await prisma.feedback.create({
    data: {
      userId,
      source: "mcp",
      category: input.category,
      comment: input.message,
      context: context as Prisma.InputJsonObject,
      createdAt: now,
    },
    select: { id: true, createdAt: true },
  });
  notifyOperatorOfFeedback({
    id: feedback.id,
    source: "mcp",
    category: input.category,
    comment: input.message,
    context: { ...input.context, contentShared: Boolean(input.postContent) },
  });
  return feedback;
}
