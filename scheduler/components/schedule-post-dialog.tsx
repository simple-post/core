"use client";

import { toast } from "sonner";

import { TrialExpiryScheduleWarningNotice } from "@/components/billing/trial-post-allowance";
import { useFeatures } from "@/hooks/use-features";
import { useSubmitPost } from "@/hooks/use-mutations";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { logClientError } from "@/lib/logger/client";
import type { SocialPost } from "@/types";

import { SchedulePicker } from "./schedule-picker";
import { SchedulePostDialogView } from "./schedule-post-dialog-view";

interface SchedulePostDialogProps {
  post: SocialPost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onScheduled?: () => void;
}

export function SchedulePostDialog({ post, open, onOpenChange, onScheduled }: SchedulePostDialogProps) {
  const { copy } = useUiCopy();
  const { hasFeature } = useFeatures();
  const submitPostMutation = useSubmitPost();
  const isRescheduling = post.status === "scheduled";
  return (
    <SchedulePostDialogView
      {...{ open, onOpenChange, isRescheduling }}
      scheduledFor={post.scheduledFor}
      busy={submitPostMutation.isPending}
      renderPicker={(props) => <SchedulePicker {...props} excludePostId={post.id} />}
      warning={(date) => <TrialExpiryScheduleWarningNotice scheduledFor={date} />}
      onSchedule={async (scheduledFor) => {
        try {
          const result = await submitPostMutation.mutateAsync({
            mode: "edit",
            postId: post.id,
            body: {
              message: post.message,
              accountIds: post.accountIds,
              postingMode: "schedule",
              scheduledFor: scheduledFor.toISOString(),
              accountOptions: post.accountOptions,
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
