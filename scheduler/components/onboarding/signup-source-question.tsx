"use client";

import { useId, useState } from "react";

import { useMutation, useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  SIGNUP_SOURCE_SKIPPED,
  SIGNUP_SOURCES,
  type SignupSource,
  type SignupSourceAnswer,
} from "@/lib/analytics/signup-source";
import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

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
  const [answer, setAnswer] = useState<SignupSource | "">("");
  const userId = session?.user.id;
  const { data } = useQuery({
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

  if (!data?.ask || (save.isSuccess && save.variables === SIGNUP_SOURCE_SKIPPED)) return null;
  return (
    <div className="grid grid-cols-1 gap-2 border-t border-border px-6 pt-5 sm:px-10">
      <label htmlFor={id} className="text-sm text-muted-foreground">
        {copy("How did you hear about SimplePost? (optional)")}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          id={id}
          value={answer}
          disabled={save.isPending}
          onChange={(event) => {
            const source = event.target.value as SignupSource;
            setAnswer(source);
            save.mutate(source);
          }}>
          <option value="" disabled>
            {copy("Choose…")}
          </option>
          {SIGNUP_SOURCES.map((source) => (
            <option key={source} value={source}>
              {labels[source]}
            </option>
          ))}
        </NativeSelect>
        {!answer && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-xs text-muted-foreground"
            disabled={save.isPending}
            onClick={() => save.mutate(SIGNUP_SOURCE_SKIPPED)}>
            {copy("Skip question")}
          </Button>
        )}
        <p role="status" className="text-xs text-muted-foreground">
          {save.isSuccess && copy("Thanks — that helps.")}
          {save.isError && copy("Could not save your answer. You can continue without it.")}
        </p>
      </div>
    </div>
  );
}
