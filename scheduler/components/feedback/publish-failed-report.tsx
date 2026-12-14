"use client";

import { useEffect, useState } from "react";

import { FEEDBACK_PROMPTS } from "@/lib/feedback/prompts";

import { FeedbackPrompt, type FeedbackPromptData } from "./feedback-prompt";

/**
 * Inline "Report this problem?" inside a failed post. The user is already
 * looking at the failure, so it skips the weekly cooldown and the session
 * limit; the server still honors a recent "No thanks".
 */
export function PublishFailedReport({
  postId,
  errorCode,
  platform,
}: {
  postId: string;
  errorCode: string;
  platform?: string;
}) {
  const [prompt, setPrompt] = useState<FeedbackPromptData | null>(null);
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ keys: "publish_failed", errorCode });
    if (platform) params.set("platform", platform);
    fetch(`/api/v1/feedback/prompts?${params}`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { prompt: FeedbackPromptData | null } | null) => {
        if (!cancelled && data?.prompt) {
          setPrompt(data.prompt);
          void fetch("/api/v1/feedback/prompts/publish_failed/shown", { method: "POST" }).catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [errorCode, platform]);

  if (!prompt || closed) return null;
  return (
    <FeedbackPrompt
      placement="inline"
      prompt={{ ...prompt, answers: FEEDBACK_PROMPTS.publish_failed.answers }}
      context={{ errorCode, objectId: postId, ...(platform && { platform }) }}
      onDismiss={() => {
        void fetch("/api/v1/feedback/prompts/publish_failed/dismiss", { method: "POST" }).catch(() => undefined);
        setClosed(true);
      }}
      onClose={() => setClosed(true)}
    />
  );
}
