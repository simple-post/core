"use client";

import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";

import { TrialExpiryScheduleWarningNotice } from "@/components/billing/trial-post-allowance";
import { useRepeatSchedule } from "@/components/repeat-picker";
import { useAccounts } from "@/hooks/use-accounts";
import { useFeatures } from "@/hooks/use-features";
import { useSubmitPost } from "@/hooks/use-mutations";
import { usePostSeries } from "@/hooks/use-post-series";
import { usePost } from "@/hooks/use-posts";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { logClientError } from "@/lib/logger/client";
import { resolveScheduleTimes, staggeredScheduleErrors } from "@/lib/scheduling/per-platform-times";
import { webAccountOptions } from "@/lib/scheduling/web-options";
import type { SocialPost } from "@/types";

import { SchedulePicker } from "./schedule-picker";
import { SchedulePostDialogView } from "./schedule-post-dialog-view";
import { useSchedulingState } from "./scheduling/use-scheduling-state";

interface SchedulePostDialogProps {
  post: SocialPost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onScheduled?: () => void;
}

export function SchedulePostDialog({ post, open, onOpenChange, onScheduled }: SchedulePostDialogProps) {
  const { copy } = useUiCopy();
  const { data: source } = usePost(open ? (post.quotePostId ?? "") : "");
  const { hasFeature } = useFeatures();
  const submitPostMutation = useSubmitPost();
  const queryClient = useQueryClient();
  const repeat = useRepeatSchedule(post.repeatRule);
  const series = usePostSeries(open ? post : null);
  // A separate copy has no rule of its own, so "Does not repeat" would be misleading.
  const repeats = series && series.others > 0 && !post.repeatRule;
  const isRescheduling = post.status === "scheduled";
  // Advanced scheduling (BIGBANG): a staggered post is rescheduled per platform; its category stays as is.
  const scheduling = useSchedulingState({ post, active: open });
  const { data: accounts = [] } = useAccounts(null, scheduling.enabled);
  const postAccounts = accounts.filter((account) => post.accountIds.includes(account.id));
  return (
    <SchedulePostDialogView
      {...{ open, isRescheduling }}
      onOpenChange={(next) => {
        if (!next) repeat.reset();
        onOpenChange(next);
      }}
      scheduledFor={post.scheduledFor}
      busy={submitPostMutation.isPending}
      invalidRepeat={repeat.invalid}
      renderPicker={(props) => (
        <>
          <SchedulePicker
            {...props}
            after={source?.status === "scheduled" ? source.scheduledFor : null}
            advanced={{ accounts: postAccounts, scheduling }}
          />
          {repeats ? (
            <p className="text-sm text-muted-foreground">
              {copy("This is one of {{count, number}} scheduled repeats. The others keep their times.", {
                count: series.total,
              })}
            </p>
          ) : (
            repeat.picker(props.scheduledDate, props.scheduledTime)
          )}
        </>
      )}
      warning={(date) => <TrialExpiryScheduleWarningNotice scheduledFor={date} />}
      onSchedule={async (scheduledFor) => {
        try {
          const schedule = scheduling.enabled
            ? resolveScheduleTimes({
                accounts: postAccounts,
                perPlatform: scheduling.perPlatform,
                platformTimes: scheduling.platformTimes,
                scheduledDate: format(scheduledFor, "yyyy-MM-dd"),
                scheduledTime: format(scheduledFor, "HH:mm"),
                lockedAccountIds: scheduling.lockedAccountIds,
                original: scheduling.original,
              })
            : null;
          if (
            scheduling.enabled &&
            Object.keys(
              staggeredScheduleErrors({
                accounts: postAccounts,
                perPlatform: scheduling.perPlatform,
                platformTimes: scheduling.platformTimes,
                scheduledDate: format(scheduledFor, "yyyy-MM-dd"),
                scheduledTime: format(scheduledFor, "HH:mm"),
                lockedAccountIds: scheduling.lockedAccountIds,
              }),
            ).length > 0
          ) {
            toast.error(copy("Scheduled time must be in the future. Please choose a later date and time."));
            return false;
          }
          const result = await submitPostMutation.mutateAsync({
            mode: "edit",
            postId: post.id,
            body: {
              message: post.message,
              accountIds: post.accountIds,
              postingMode: "schedule",
              ...(schedule?.kind === "staggered"
                ? { accountSchedules: schedule.accountSchedules }
                : { scheduledFor: (schedule?.kind === "single" ? schedule.scheduledFor : scheduledFor).toISOString() }),
              ...(schedule?.kind === "staggered"
                ? repeat.plan(schedule.earliest)
                : repeat.plan(schedule?.kind === "single" ? schedule.scheduledFor : scheduledFor)),
              accountOptions: webAccountOptions(post.accountOptions, postAccounts),
              expectedUpdatedAt: post.updatedAt ? new Date(post.updatedAt).toISOString() : undefined,
              accountOverrides: post.accountOverrides,
              repost: {
                enabled: post.repostEnabled === true,
                delayHours: post.repostDelayHours ?? 12,
              },
              ...(hasFeature("BIGBANG") && post.firstCommentEnabled
                ? {
                    firstComment: {
                      enabled: true,
                      text: post.firstCommentText ?? "",
                      delayMinutes: post.firstCommentDelayMinutes ?? 0,
                    },
                  }
                : {}),
              media: post.media,
              thread: post.thread,
              quotePostId: post.quotePostId ?? null,
            },
          });
          if (scheduling.enabled) void queryClient.invalidateQueries({ queryKey: ["posting-slots"] });

          if (result.warnings?.length) {
            for (const warning of result.warnings) toast.warning(warning.message);
          } else {
            toast.success(isRescheduling ? copy("Post rescheduled.") : copy("Draft scheduled."));
          }

          onScheduled?.();
          return true;
        } catch (error) {
          const message = error instanceof Error ? error.message : copy("Failed to schedule post.");
          logClientError(error, "Failed to schedule post", { postId: post.id });
          toast.error(message);
          return false;
        }
      }}
    />
  );
}
