"use client";

import { useCallback, useEffect, useState } from "react";

import { createPortal } from "react-dom";

import {
  claimCorner,
  cornerClaimedBy,
  markSessionPromptShown,
  sessionPromptShown,
  useDialogOpen,
} from "@/lib/feedback/client";
import type { FeedbackPromptKey } from "@/lib/feedback/prompts";

import { FeedbackPrompt, type FeedbackPromptData } from "./feedback-prompt";

/** Let the screen settle before asking anything. */
const SETTLE_MS = 1500;

export interface FeedbackPromptHostProps {
  /** Prompt keys this screen can host, in priority order. */
  keys: FeedbackPromptKey[];
  moment?: "post_scheduled";
  platform?: string;
  errorCode?: string;
  /** Hold the prompt while the screen is busy (loading, composing, connecting). */
  paused?: boolean;
}

function post(path: string) {
  return fetch(path, { method: "POST" }).catch(() => undefined);
}

/**
 * Asks the server whether this screen may show a prompt, then shows at most one
 * small corner card per session, never over a dialog. The server owns every
 * cooldown, so this component only handles timing and presentation.
 */
export function FeedbackPromptHost({ keys, moment, platform, errorCode, paused = false }: FeedbackPromptHostProps) {
  const [prompt, setPrompt] = useState<FeedbackPromptData | null>(null);
  const [closed, setClosed] = useState(false);
  const dialogOpen = useDialogOpen();
  const keyList = keys.join(",");

  useEffect(() => {
    if (paused || prompt || closed || sessionPromptShown() || cornerClaimedBy()) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const params = new URLSearchParams({ keys: keyList });
      if (moment) params.set("moment", moment);
      if (platform) params.set("platform", platform);
      if (errorCode) params.set("errorCode", errorCode);
      try {
        const response = await fetch(`/api/v1/feedback/prompts?${params}`, { cache: "no-store" });
        if (!response.ok || cancelled) return;
        const data = (await response.json()) as { prompt: FeedbackPromptData | null };
        if (cancelled || !data.prompt || sessionPromptShown() || !claimCorner("feedback")) return;
        markSessionPromptShown(data.prompt.key);
        setPrompt(data.prompt);
        void post(`/api/v1/feedback/prompts/${data.prompt.key}/shown`);
      } catch {
        // Feedback is optional; never surface an error for it.
      }
    }, SETTLE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [keyList, moment, platform, errorCode, paused, prompt, closed]);

  const dismiss = useCallback(() => {
    if (prompt) void post(`/api/v1/feedback/prompts/${prompt.key}/dismiss`);
    setClosed(true);
  }, [prompt]);
  const close = useCallback(() => setClosed(true), []);

  if (!prompt || closed || dialogOpen || paused) return null;
  return createPortal(
    <FeedbackPrompt
      prompt={prompt}
      context={{ ...(platform && { platform }), ...(errorCode && { errorCode }) }}
      onDismiss={dismiss}
      onClose={close}
    />,
    document.body,
  );
}
