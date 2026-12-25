"use client";

import { useId, useRef } from "react";

import { useMutation, useQuery } from "@tanstack/react-query";

import { NativeSelect } from "@/components/ui/native-select";
import {
  SIGNUP_SOURCE_SKIPPED,
  SIGNUP_SOURCES,
  type SignupSource,
  type SignupSourceAnswer,
} from "@/lib/analytics/signup-source";
import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

async function fetchQuestion(): Promise<{ ask: boolean }> {
  const response = await fetch("/api/v1/signup-source", { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load the signup question");
  return (await response.json()) as { ask: boolean };
}

async function saveAnswer(source: SignupSourceAnswer): Promise<void> {
  const response = await fetch("/api/v1/signup-source", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source }),
  });
  if (!response.ok) throw new Error("Could not save the signup answer");
}

/** One optional question. Setup works the same whether it is answered, skipped, ignored or fails to save. */
export function SignupSourceQuestion() {
  const { copy } = useUiCopy();
  const { data: session } = useSession();
  const id = useId();
  const status = useRef<HTMLParagraphElement>(null);
  const userId = session?.user.id;
  const { data, isPending } = useQuery({
    queryKey: ["signup-source", userId],
    queryFn: fetchQuestion,
    enabled: Boolean(userId),
    staleTime: Number.POSITIVE_INFINITY,
    // A remounted guide must not show a question that was just answered.
    gcTime: 0,
    retry: false,
  });
  const save = useMutation({ mutationFn: saveAnswer });
  const labels: Record<SignupSource, string> = {
    ai_assistant: copy("AI assistant (ChatGPT, Claude, Perplexity…)"),
    search: copy("Google or another search engine"),
    social_media: copy("Social media"),
    recommendation: copy("Friend or colleague"),
    article_or_video: copy("Article, newsletter or video"),
    ad: copy("Ad"),
    other: copy("Other"),
  };

  if (!isPending && !data?.ask) return null;
  // Lays out inside the guide's footer row, next to "Skip setup". Phones put the label on its own line.
  // While loading it keeps its space but stays hidden, so the setup steps do not move when it appears.
  return (
    <div className={cn("contents text-xs text-muted-foreground", isPending && "invisible")}>
      {save.isIdle && (
        <>
          <label htmlFor={id} className="basis-full sm:basis-auto">
            {copy("How did you hear about SimplePost? (optional)")}
          </label>
          <NativeSelect
            id={id}
            defaultValue=""
            className="-ms-1 h-8 w-28 shrink-0 rounded-md border-transparent bg-card px-0 text-xs text-muted-foreground"
            onChange={(event) => {
              // The select goes away now. Without this, focus would jump to the dialog and outline all of it.
              status.current?.focus();
              save.mutate(event.target.value as SignupSourceAnswer);
            }}>
            <option value="" disabled>
              {copy("Choose…")}
            </option>
            {SIGNUP_SOURCES.map((source) => (
              <option key={source} value={source}>
                {labels[source]}
              </option>
            ))}
            <option value={SIGNUP_SOURCE_SKIPPED}>{copy("Skip question")}</option>
          </NativeSelect>
        </>
      )}
      <p
        ref={status}
        role="status"
        tabIndex={-1}
        className={cn("outline-none", save.isIdle ? "sr-only" : "min-w-0 flex-1")}>
        {save.isSuccess && save.variables !== SIGNUP_SOURCE_SKIPPED && copy("Thanks — that helps.")}
        {save.isError && copy("Could not save your answer. You can continue without it.")}
      </p>
    </div>
  );
}
