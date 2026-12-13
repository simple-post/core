"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Check, ThumbsDown, ThumbsUp, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FEEDBACK_COMMENT_MAX, UNSUPPORTED_PLATFORM_CHIPS, type FeedbackPromptKey } from "@/lib/feedback/prompts";
import type { PromptConfig } from "@/lib/feedback/store";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

export type FeedbackPromptData = Pick<PromptConfig, "key" | "answers" | "issues" | "params">;

/** Every question, button and chip is a literal so the copy extractor can find it. */
function question(key: FeedbackPromptKey, params: Record<string, string>, copy: SourceCopy): string {
  switch (key) {
    case "platforms_first_visit": {
      return copy("Missing a platform you need?");
    }
    case "platform_connect_failed": {
      return params.platform
        ? copy("Couldn't connect {{platform}}? Tell us what happened.", { platform: params.platform })
        : copy("Couldn't connect your account? Tell us what happened.");
    }
    case "first_post_scheduled": {
      return copy("Was scheduling easy?");
    }
    case "first_publish_result": {
      return params.platform
        ? copy("Did your post look right on {{platform}}?", { platform: params.platform })
        : copy("Did your post look right?");
    }
    case "publish_failed": {
      return copy("Report this problem?");
    }
    case "planning_view": {
      return copy("How's planning your posts going?");
    }
  }
}

function answerLabel(label: string, copy: SourceCopy): string {
  switch (label) {
    case "missing_yes": {
      return copy("Yes, tell us which");
    }
    case "all_good": {
      return copy("All good");
    }
    case "report": {
      return copy("Report");
    }
    case "thumbs_up": {
      return copy("Yes");
    }
    case "thumbs_down": {
      return copy("No");
    }
    case "yes": {
      return copy("Yes");
    }
    case "not_quite": {
      return copy("Not quite");
    }
    case "great": {
      return copy("Great");
    }
    case "okay": {
      return copy("Okay");
    }
    case "not_good": {
      return copy("Not good");
    }
    default: {
      return label;
    }
  }
}

function issueLabel(issue: string, copy: SourceCopy): string {
  const platform = UNSUPPORTED_PLATFORM_CHIPS.find(({ id }) => id === issue);
  if (platform) return platform.name;
  switch (issue) {
    case "permissions_screen": {
      return copy("The permissions screen");
    }
    case "wrong_account": {
      return copy("Wrong account");
    }
    case "error_page": {
      return copy("An error page");
    }
    case "hung": {
      return copy("It just hung");
    }
    case "time_zones": {
      return copy("Time zones");
    }
    case "calendar": {
      return copy("The calendar");
    }
    case "too_many_steps": {
      return copy("Too many steps");
    }
    case "missing_options": {
      return copy("Couldn't find options");
    }
    case "formatting": {
      return copy("Formatting");
    }
    case "media": {
      return copy("Media");
    }
    case "link_preview": {
      return copy("Link preview");
    }
    case "hashtags_mentions": {
      return copy("Hashtags or mentions");
    }
    case "hard_to_see_week": {
      return copy("Hard to see the week");
    }
    case "rescheduling_clunky": {
      return copy("Rescheduling is clunky");
    }
    case "missing_bulk_actions": {
      return copy("Missing bulk actions");
    }
    default: {
      return copy("Other");
    }
  }
}

export interface FeedbackPromptProps {
  prompt: FeedbackPromptData;
  /** Error code and platform for failure reports, attached automatically. */
  context?: Record<string, string>;
  /** "corner" floats in the bottom corner; "inline" sits inside a failed-post panel. */
  placement?: "corner" | "inline";
  onDismiss: () => void;
  onClose: () => void;
  /** Test seam; defaults to fetch. */
  submit?: (body: unknown) => Promise<Response>;
}

/** Small, non-blocking question card. Positive answers close with thanks; others open chips and a comment. */
export function FeedbackPrompt({
  prompt,
  context,
  placement = "corner",
  onDismiss,
  onClose,
  submit = (body) =>
    fetch("/api/v1/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
}: FeedbackPromptProps) {
  const { copy, locale } = useUiCopy();
  const questionId = useId();
  const commentId = useId();
  const sending = useRef(false);
  const [rating, setRating] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [state, setState] = useState<"asking" | "details" | "saving" | "done">("asking");
  const [error, setError] = useState<string | null>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const reportOnly = prompt.key === "publish_failed";

  useEffect(() => {
    if (state === "details") detailsRef.current?.querySelector<HTMLElement>("button, textarea")?.focus();
  }, [state]);
  useEffect(() => {
    if (state !== "done") return;
    const timer = window.setTimeout(onClose, 5000);
    return () => window.clearTimeout(timer);
  }, [state, onClose]);

  async function send(nextRating: string) {
    if (sending.current) return;
    sending.current = true;
    setState("saving");
    setError(null);
    try {
      const response = await submit({
        source: "in_app_prompt",
        promptKey: prompt.key,
        rating: nextRating,
        ...(prompt.key === "platforms_first_visit" && nextRating === "BAD" && { category: "missing_feature" }),
        ...(reportOnly && { category: "bug" }),
        issues,
        ...(comment.trim() && { comment }),
        context: {
          screen:
            typeof window === "undefined" ? undefined : window.location.pathname.replaceAll(/[a-z0-9]{20,}/gi, ":id"),
          clientPlatform: "web",
          locale,
          ...context,
        },
      });
      if (!response.ok) {
        setError(
          response.status === 429
            ? copy("Too much feedback in a short time. Please try again later.")
            : copy("Couldn't send your feedback. Please try again."),
        );
        setState(isPositive(prompt, nextRating) ? "asking" : "details");
        return;
      }
      setState("done");
    } catch {
      setError(copy("Couldn't send your feedback. Please try again."));
      setState(isPositive(prompt, nextRating) ? "asking" : "details");
    } finally {
      sending.current = false;
    }
  }

  function choose(answer: PromptConfig["answers"][number]) {
    setRating(answer.rating);
    if (answer.positive) void send(answer.rating);
    else setState("details");
  }

  const dismissLabel = reportOnly ? copy("No thanks") : copy("Dismiss");
  const shell = (children: ReactNode) => (
    <section
      aria-labelledby={questionId}
      aria-live="polite"
      className={cn(
        "simplepost-visual text-start",
        placement === "corner"
          ? "fixed bottom-4 end-4 z-40 w-[min(23rem,calc(100vw-2rem))] rounded-2xl border border-border bg-card p-4 shadow-xl motion-safe:animate-reveal"
          : "rounded-xl border border-border bg-background/60 p-3",
      )}>
      {children}
    </section>
  );

  if (state === "done") {
    return shell(
      <div className="flex items-center justify-between gap-3">
        <p id={questionId} role="status" className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
          <Check className="size-4 text-primary" aria-hidden />
          {copy("Thanks — that helps.")}
        </p>
        <CloseButton label={copy("Close")} onClick={onClose} />
      </div>,
    );
  }

  const thumbs = prompt.key === "first_post_scheduled";
  const showDetails = state === "details" || (state === "saving" && rating !== null && !isPositive(prompt, rating));
  return shell(
    <>
      <div className="flex items-start justify-between gap-3">
        <p id={questionId} className="pt-1.5 text-sm font-semibold leading-snug text-foreground">
          {question(prompt.key, prompt.params, copy)}
        </p>
        {placement === "corner" && <CloseButton label={dismissLabel} onClick={onDismiss} />}
      </div>
      {!showDetails && (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-labelledby={questionId}>
          {prompt.answers.map((answer) => (
            <Button
              key={answer.label}
              type="button"
              size="sm"
              variant={answer.positive || reportOnly ? "default" : "outline"}
              disabled={state === "saving"}
              aria-label={thumbs ? answerLabel(answer.label, copy) : undefined}
              className="min-h-11 min-w-11 motion-reduce:transform-none motion-reduce:transition-none sm:min-h-9"
              onClick={() => choose(answer)}>
              {thumbs ? (
                answer.positive ? (
                  <ThumbsUp className="size-4" aria-hidden />
                ) : (
                  <ThumbsDown className="size-4" aria-hidden />
                )
              ) : (
                answerLabel(answer.label, copy)
              )}
            </Button>
          ))}
          {(reportOnly || prompt.key === "platform_connect_failed") && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-11 motion-reduce:transition-none sm:min-h-9"
              onClick={onDismiss}>
              {dismissLabel}
            </Button>
          )}
        </div>
      )}
      {showDetails && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (rating) void send(rating);
          }}>
          <div ref={detailsRef}>
            {prompt.issues.length > 0 && (
              <>
                <p className="text-xs font-medium text-muted-foreground">
                  {prompt.key === "platforms_first_visit" ? copy("Which ones?") : copy("What got in the way?")}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={copy("Choose any that apply")}>
                  {prompt.issues.map((issue) => {
                    const selected = issues.includes(issue);
                    return (
                      <button
                        key={issue}
                        type="button"
                        aria-pressed={selected}
                        disabled={state === "saving"}
                        onClick={() =>
                          setIssues((current) =>
                            selected ? current.filter((item) => item !== issue) : [...current, issue],
                          )
                        }
                        className={cn(
                          "min-h-9 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
                          selected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-foreground hover:bg-secondary",
                        )}>
                        {issueLabel(issue, copy)}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            <label htmlFor={commentId} className="sr-only">
              {copy("Comment")}
            </label>
            <textarea
              id={commentId}
              dir="auto"
              rows={2}
              value={comment}
              maxLength={FEEDBACK_COMMENT_MAX}
              disabled={state === "saving"}
              onChange={(event) => setComment(event.target.value)}
              placeholder={
                prompt.key === "platforms_first_visit" && issues.includes("other")
                  ? copy("Which platform?")
                  : copy("Anything else? (optional)")
              }
              className="mt-3 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm leading-5 text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
            {reportOnly && (
              <p className="mt-1 text-xs text-muted-foreground">
                {copy("We'll include the error code and platform, not your post text.")}
              </p>
            )}
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="motion-reduce:transition-none"
              disabled={state === "saving"}
              onClick={onDismiss}>
              {reportOnly ? copy("No thanks") : copy("Cancel")}
            </Button>
            <Button type="submit" size="sm" className="motion-reduce:transform-none" disabled={state === "saving"}>
              {state === "saving" ? copy("Sending…") : copy("Send")}
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </>,
  );
}

function isPositive(prompt: FeedbackPromptData, rating: string) {
  return prompt.answers.some((answer) => answer.rating === rating && answer.positive);
}

function CloseButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
      <X className="size-4" aria-hidden />
    </button>
  );
}
