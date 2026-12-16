import { appSettings } from "@/lib/config/runtime";
import { createLogger, serializeError } from "@/lib/logger";
import { sendTelegramOperatorAlert } from "@/lib/logger/telegram";

const log = createLogger("feedback");

export interface FeedbackNotification {
  id: string;
  source: string;
  promptKey?: string;
  rating?: string;
  category?: string;
  issues?: string[];
  comment?: string;
  context?: Record<string, unknown>;
}

/** Plain text for the operator channel. Never includes post content or the user's email. */
export function formatFeedbackNotification(feedback: FeedbackNotification): string {
  const context = Object.entries(feedback.context ?? {})
    .filter(([key, value]) => key !== "postContent" && value !== undefined && value !== "")
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(", ");
  return [
    `SimplePost feedback (${feedback.source})`,
    feedback.promptKey && `Prompt: ${feedback.promptKey}`,
    feedback.rating && `Rating: ${feedback.rating}`,
    feedback.category && `Category: ${feedback.category}`,
    feedback.issues?.length ? `Issues: ${feedback.issues.join(", ")}` : undefined,
    feedback.comment && `Comment: ${feedback.comment.slice(0, 1500)}`,
    context && `Context: ${context}`,
    `ID: ${feedback.id}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Best effort: never awaited by the request, never throws, never runs in tests. */
export function notifyOperatorOfFeedback(feedback: FeedbackNotification): void {
  if (appSettings.JEST_WORKER_ID || appSettings.FEEDBACK_OPERATOR_ALERTS === "false") return;
  void sendTelegramOperatorAlert(formatFeedbackNotification(feedback)).catch((error: unknown) =>
    log.warn({ err: serializeError(error) }, "Feedback operator alert failed"),
  );
}
