"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Feature } from "@prisma/client";

import { useAccounts } from "@/hooks/use-accounts";
import { useFeatures } from "@/hooks/use-features";
import {
  platformTimesFromSchedules,
  type PlatformTimes,
  type ScheduleAccount,
} from "@/lib/scheduling/per-platform-times";
import type { SocialPost } from "@/types";

/** BIGBANG scheduling state of a composer: category, and optional per-platform times. */
export interface SchedulingState {
  /** False without Feature.BIGBANG: every other field is inert and the UI must not render it. */
  enabled: boolean;
  categoryId: string | null;
  setCategoryId: (value: string | null) => void;
  perPlatform: boolean;
  setPerPlatform: (value: boolean) => void;
  platformTimes: PlatformTimes;
  setPlatformTimes: (value: PlatformTimes) => void;
  /** Back to "no category, one time" (used when the draft is cleared). */
  reset: () => void;
}

/**
 * State for the category selector and the per-platform schedule fields.
 * With an existing post it starts from the post's category and, for staggered
 * posts, its per-platform times (prefilled once the accounts have loaded).
 * `active` restarts the state from the post, e.g. each time a dialog opens.
 */
export function useSchedulingState({
  post,
  active = true,
  prefillSchedule = true,
}: {
  post?: Pick<SocialPost, "id" | "categoryId" | "accountSchedules">;
  active?: boolean;
  /** Duplicating a post keeps its category but not its (past) times. */
  prefillSchedule?: boolean;
} = {}): SchedulingState {
  const enabled = useFeatures().hasFeature(Feature.BIGBANG);
  const { data: accounts = [] } = useAccounts(null, enabled);
  const [categoryId, setCategoryId] = useState<string | null>(post?.categoryId ?? null);
  const [perPlatform, setPerPlatform] = useState(false);
  const [platformTimes, setPlatformTimes] = useState<PlatformTimes>({});
  const prefilled = useRef(false);

  const postId = post?.id;
  const postCategoryId = post?.categoryId ?? null;
  useEffect(() => {
    if (!active) return;
    setCategoryId(postCategoryId);
    setPerPlatform(false);
    setPlatformTimes({});
    prefilled.current = false;
  }, [active, postCategoryId, postId]);

  const schedules = post?.accountSchedules;
  useEffect(() => {
    if (!enabled || !active || !prefillSchedule || prefilled.current || accounts.length === 0) return;
    prefilled.current = true;
    if (!schedules?.length) return;
    const prefill = platformTimesFromSchedules(accounts as ScheduleAccount[], schedules);
    setPerPlatform(prefill.perPlatform);
    setPlatformTimes(prefill.platformTimes);
  }, [accounts, active, enabled, prefillSchedule, schedules]);

  const reset = useCallback(() => {
    setCategoryId(null);
    setPerPlatform(false);
    setPlatformTimes({});
  }, []);

  return { enabled, categoryId, setCategoryId, perPlatform, setPerPlatform, platformTimes, setPlatformTimes, reset };
}
