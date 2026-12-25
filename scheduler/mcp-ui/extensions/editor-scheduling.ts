import { useMemo, useRef } from "react";

import type { SchedulingState } from "@/components/scheduling/use-scheduling-state";
import type { PlatformTimes } from "@/lib/scheduling/per-platform-times";

import type { EditorContent } from "./types";

/** The web composer's category and per-platform times, stored in the working copy. */
export function useEditorScheduling({
  content,
  update,
  enabled,
  publishedAccountIds,
}: {
  content: EditorContent;
  update: (patch: Partial<EditorContent>) => void;
  enabled: boolean;
  publishedAccountIds: string[] | undefined;
}): SchedulingState {
  // Times survive switching "Different time per platform" off and on again. The picker
  // also sets them just before it switches the mode on.
  const times = useRef<PlatformTimes>(content.platformTimes ?? {});
  if (content.platformTimes) times.current = content.platformTimes;
  const staggered = useRef(false);
  staggered.current = Boolean(content.platformTimes);
  const lockedAccountIds = useMemo(() => new Set(publishedAccountIds), [publishedAccountIds]);
  return {
    enabled,
    categoryId: content.categoryId ?? null,
    setCategoryId: (categoryId) => update({ categoryId }),
    perPlatform: staggered.current,
    setPerPlatform: (on) => {
      staggered.current = on;
      update({ platformTimes: on ? times.current : null });
    },
    platformTimes: times.current,
    setPlatformTimes: (value) => {
      times.current = value;
      if (staggered.current) update({ platformTimes: value });
    },
    lockedAccountIds,
    // The server compares with the saved post, so untouched times stay exact.
    original: null,
    reset: () => {
      times.current = {};
      staggered.current = false;
      update({ categoryId: null, platformTimes: null });
    },
  };
}
