"use client";

import { createContext, useContext, type ReactNode } from "react";

import { usePostDraft } from "@/components/post-draft-context";
import { useOptionalComposerSchedule } from "@/components/scheduling/composer-schedule";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";

const LeaveContext = createContext<(leave: () => void) => void>((leave) => leave());

/** Runs a navigation, after asking if an edited post would lose its changes. */
export const useLeaveGuard = () => useContext(LeaveContext);

/** Protects an edited post in its composer and its per-account pages, which share one draft below `path`. */
export function UnsavedPostChanges({ path, children }: { path: string; children: ReactNode }) {
  const { isDirty } = usePostDraft();
  const schedule = useOptionalComposerSchedule();
  const dirty = isDirty || Boolean(schedule?.scheduling.edited || schedule?.repeat.edited);
  const guard = useUnsavedChanges(dirty, (pathname) => pathname === path || pathname.startsWith(`${path}/`));
  return <LeaveContext.Provider value={guard}>{children}</LeaveContext.Provider>;
}
