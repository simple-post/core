"use client";

import { createContext, useContext, type ReactNode } from "react";

import { useRepeatSchedule } from "@/components/repeat-picker";
import { useSchedulingState, type SchedulingState } from "@/components/scheduling/use-scheduling-state";
import type { SocialPost } from "@/types";

const ScheduleContext = createContext<{
  scheduling: SchedulingState;
  repeat: ReturnType<typeof useRepeatSchedule>;
} | null>(null);

// The main editor and Customize are sibling routes. Keep unsaved times,
// category and recurrence alive for the lifetime of this personal post draft.
export function ComposerScheduleProvider({
  post,
  duplicate = false,
  children,
}: {
  post?: SocialPost;
  duplicate?: boolean;
  children: ReactNode;
}) {
  const scheduling = useSchedulingState({ post, prefillSchedule: !duplicate });
  const repeat = useRepeatSchedule(duplicate ? null : post?.repeatRule);
  return <ScheduleContext.Provider value={{ scheduling, repeat }}>{children}</ScheduleContext.Provider>;
}

export function useOptionalComposerSchedule() {
  return useContext(ScheduleContext);
}
export function useComposerSchedule() {
  const value = useOptionalComposerSchedule();
  if (!value) throw new Error("Missing composer schedule provider");
  return value;
}
