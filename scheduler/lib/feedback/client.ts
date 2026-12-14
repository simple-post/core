"use client";

import { useEffect, useState } from "react";

/** One corner card per browser session: a feedback prompt or the major What's New card, never both. */
const CORNER_KEY = "simplepost:corner-card";
/** One feedback prompt per session; the user-initiated failure report is exempt. */
const SESSION_PROMPT_KEY = "simplepost:feedback:session-prompt";
/** Set by the composer when scheduling succeeds, read once by the dashboard. */
export const FEEDBACK_MOMENT_KEY = "simplepost:feedback:moment";

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function cornerClaimedBy(): string | null {
  return storage()?.getItem(CORNER_KEY) ?? null;
}

export function claimCorner(owner: "feedback" | "whats-new"): boolean {
  const store = storage();
  if (!store) return false;
  const current = store.getItem(CORNER_KEY);
  if (current && current !== owner) return false;
  store.setItem(CORNER_KEY, owner);
  return true;
}

export function sessionPromptShown(): boolean {
  return Boolean(storage()?.getItem(SESSION_PROMPT_KEY));
}

export function markSessionPromptShown(key: string) {
  storage()?.setItem(SESSION_PROMPT_KEY, key);
}

export function rememberFeedbackMoment(moment: "post_scheduled") {
  storage()?.setItem(FEEDBACK_MOMENT_KEY, moment);
}

export function takeFeedbackMoment(): "post_scheduled" | undefined {
  const store = storage();
  const value = store?.getItem(FEEDBACK_MOMENT_KEY);
  store?.removeItem(FEEDBACK_MOMENT_KEY);
  return value === "post_scheduled" ? value : undefined;
}

function dialogOpen(): boolean {
  return Boolean(
    document.querySelector('[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), [aria-modal="true"]'),
  );
}

/** True while any modal dialog is open, so corner cards never sit over one. */
export function useDialogOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const update = () => setOpen(dialogOpen());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "hidden"],
    });
    return () => observer.disconnect();
  }, []);
  return open;
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false);
}
