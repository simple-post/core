"use client";

import { useEffect, useMemo, useState } from "react";

import { usePostingSlots } from "@/hooks/use-posting-slots";
import { usePaginatedPosts } from "@/hooks/use-posts";
import { getUpcomingSlotOccurrences, slotOccurrenceKey } from "@/lib/posting-slots/occurrences";

import { SchedulePickerView } from "./schedule-picker-view";

// How many upcoming slot occurrences to offer in the picker list.
const UPCOMING_SLOT_COUNT = 14;

interface SchedulePickerProps {
  scheduledDate: string;
  scheduledTime: string;
  onScheduledDateChange: (value: string) => void;
  onScheduledTimeChange: (value: string) => void;
  /** Post being edited, so its own scheduled time doesn't count as a filled slot. */
  excludePostId?: string;
}

/**
 * Schedule section of the post forms: one-click "next open slot" scheduling
 * and a list of upcoming posting slots on top of the custom date-time picker.
 * Falls back to just the custom picker when no slots are configured.
 */
export function SchedulePicker({
  scheduledDate,
  scheduledTime,
  onScheduledDateChange,
  onScheduledTimeChange,
  excludePostId,
}: SchedulePickerProps) {
  const { data: slots = [], isLoading: slotsLoading } = usePostingSlots();
  // Slot occupancy only needs upcoming scheduled posts; 100 covers any
  // realistic queue and matches the API's page-size cap.
  const { data: scheduledPosts } = usePaginatedPosts("scheduled", 1, 100);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const interval = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(interval);
  }, []);

  const upcomingSlots = useMemo(() => getUpcomingSlotOccurrences(slots, now, UPCOMING_SLOT_COUNT), [now, slots]);

  const filledSlotKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const post of scheduledPosts?.posts ?? []) {
      if (post.id !== excludePostId && post.scheduledFor) {
        keys.add(slotOccurrenceKey(post.scheduledFor));
      }
    }
    return keys;
  }, [excludePostId, scheduledPosts?.posts]);

  return (
    <SchedulePickerView
      scheduledDate={scheduledDate}
      scheduledTime={scheduledTime}
      onScheduledDateChange={onScheduledDateChange}
      onScheduledTimeChange={onScheduledTimeChange}
      onSelectSlot={(key) => {
        const [date, time] = key.split("T");
        onScheduledDateChange(date);
        onScheduledTimeChange(time);
      }}
      upcomingSlots={upcomingSlots}
      filledSlotKeys={filledSlotKeys}
      slotsLoading={slotsLoading}
      hasConfiguredSlots={slots.length > 0}
    />
  );
}
