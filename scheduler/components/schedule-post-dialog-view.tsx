"use client";

import { useEffect, useMemo, useState } from "react";

import { format } from "date-fns";
import { toast } from "sonner";

import { scheduledTimeMessage } from "@/lib/i18n/scheduled-time-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { getLocalScheduledDateTimeError, parseLocalScheduledDateTime } from "@/lib/validations/scheduled-time";
import type { SocialPost } from "@/types";

import { SchedulePickerView } from "./schedule-picker-view";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

export function SchedulePostDialogView({
  open,
  onOpenChange,
  scheduledFor: initialTime,
  approved = false,
  isRescheduling = false,
  busy,
  onSchedule,
  invalidRepeat,
  renderPicker,
  warning,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scheduledFor?: SocialPost["scheduledFor"];
  approved?: boolean;
  isRescheduling?: boolean;
  busy: boolean;
  onSchedule: (date: Date) => Promise<boolean>;
  invalidRepeat?: (date: string, time: string) => boolean;
  renderPicker?: (
    props: Pick<
      React.ComponentProps<typeof SchedulePickerView>,
      "scheduledDate" | "scheduledTime" | "onScheduledDateChange" | "onScheduledTimeChange"
    >,
  ) => React.ReactNode;
  warning?: (date: Date | null) => React.ReactNode;
}) {
  const { copy } = useUiCopy();
  const [scheduledDate, setScheduledDate] = useState("");
  const [scheduledTime, setScheduledTime] = useState("");
  const scheduledForPreview = useMemo(
    () => (scheduledDate && scheduledTime ? parseLocalScheduledDateTime(scheduledDate, scheduledTime) : null),
    [scheduledDate, scheduledTime],
  );

  useEffect(() => {
    if (!open) return;

    setScheduledDate(initialTime ? format(initialTime, "yyyy-MM-dd") : "");
    setScheduledTime(initialTime ? format(initialTime, "HH:mm") : "");
  }, [open, initialTime]);

  const handleSchedule = async () => {
    const scheduleError = getLocalScheduledDateTimeError(scheduledDate, scheduledTime);
    if (scheduleError) {
      toast.error(scheduledTimeMessage(scheduleError, copy));
      return;
    }

    const scheduledFor = parseLocalScheduledDateTime(scheduledDate, scheduledTime);
    if (!scheduledFor) {
      toast.error(copy("Choose a valid date and time before scheduling this post."));
      return;
    }

    if (await onSchedule(scheduledFor)) onOpenChange(false);
  };

  const pickerProps = {
    scheduledDate,
    scheduledTime,
    onScheduledDateChange: setScheduledDate,
    onScheduledTimeChange: setScheduledTime,
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && busy) return;
        onOpenChange(nextOpen);
      }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {approved
              ? copy("Schedule approved post")
              : isRescheduling
                ? copy("Reschedule post")
                : copy("Schedule draft")}
          </DialogTitle>
          <DialogDescription>
            {approved || isRescheduling
              ? copy("Choose a new date and time for this post.")
              : copy("Choose when this draft should be published.")}
          </DialogDescription>
        </DialogHeader>

        {renderPicker ? renderPicker(pickerProps) : <SchedulePickerView {...pickerProps} />}
        {warning?.(scheduledForPreview)}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {copy("Cancel")}{" "}
          </Button>
          <Button
            type="button"
            onClick={handleSchedule}
            disabled={busy || invalidRepeat?.(scheduledDate, scheduledTime)}>
            {busy
              ? isRescheduling
                ? copy("Rescheduling...")
                : copy("Scheduling...")
              : isRescheduling
                ? copy("Reschedule")
                : copy("Schedule")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
