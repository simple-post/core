"use client";

import { useEffect, useRef } from "react";

import { browserTimeZone, usePublishingTimeZone, useSavePublishingTimeZone } from "@/hooks/use-publishing-timezone";

/**
 * Saves the browser's timezone for accounts that have none, so assistants read
 * posting slots at the same moments as this calendar. A saved choice is kept.
 */
export function TimeZoneSync() {
  const { data } = usePublishingTimeZone();
  const { mutate } = useSavePublishingTimeZone();
  const attempted = useRef(false);
  const missing = data?.timeZoneConfirmed === false;
  useEffect(() => {
    if (!missing || attempted.current) return;
    attempted.current = true;
    mutate(browserTimeZone());
  }, [missing, mutate]);
  return null;
}
