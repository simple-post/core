"use client";

import { useId, type FormEventHandler, type ReactNode } from "react";

import { Trash2 } from "lucide-react";

import { ComposerColumns } from "@/components/composer-columns";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { UiCopy } from "@/components/ui-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { PostingMode } from "@/types";

export function ComposerHeading({ edit = false, actions }: { edit?: boolean; actions?: ReactNode }) {
  const { copy } = useUiCopy();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="flex items-center gap-3">
        <div className="section-kicker !mb-0">
          <span className="section-kicker-dot" />
          <span className="section-kicker-label">{copy("Compose")}</span>
        </div>
        <span className="h-3 w-px bg-border" />
        <h1 className="text-xl font-semibold tracking-[-0.025em] text-foreground">
          {edit ? (
            copy("Edit post")
          ) : (
            <UiCopy source="Create a <part1>post</part1>" components={{ part1: <span className="text-primary" /> }} />
          )}
        </h1>
      </div>
      {actions && <div className="ms-auto flex items-center gap-1">{actions}</div>}
    </div>
  );
}

export function ComposerClearButton({ enabled, onClick }: { enabled?: boolean; onClick: () => void }) {
  const { copy } = useUiCopy();
  const confirm = useConfirm();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={!enabled}
      className="h-8 gap-1.5 px-2 text-xs text-muted-foreground"
      onClick={() =>
        confirm(copy("This removes the text, media, accounts and settings you've added."), onClick, {
          title: copy("Clear this post?"),
          action: copy("Clear all"),
        })
      }>
      <UiCopy source="<part1></part1>Clear all" components={{ part1: <Trash2 className="h-3.5 w-3.5" /> }} />
    </Button>
  );
}

export function ComposerDestinationNotice() {
  const { copy } = useUiCopy();
  return (
    <div className="p-3 rounded-lg border border-border bg-card text-sm text-muted-foreground">
      {copy("Select at least one account to publish your content.")}
    </div>
  );
}

export function PostComposer({
  header,
  destinations,
  content,
  mediaOptions,
  platformOptions,
  quote,
  schedule,
  hidePostingMode,
  disablePostNow,
  scheduleLabel,
  addons,
  feedback,
  submitNotice,
  preview,
  children,
  postingMode,
  onPostingModeChange,
  onClear,
  clearEnabled,
  onCancel,
  cancelDisabled,
  onSubmit,
  disabled,
  submitting,
  validating,
  submitLabel,
}: {
  header?: ReactNode;
  destinations: ReactNode;
  content: ReactNode;
  mediaOptions?: ReactNode;
  platformOptions?: ReactNode;
  quote?: ReactNode;
  schedule?: ReactNode;
  hidePostingMode?: boolean;
  disablePostNow?: boolean;
  scheduleLabel?: string;
  /** Extra sections after the platform options, e.g. team planning. */
  addons?: ReactNode;
  feedback?: ReactNode;
  /** What stops this post from going out, right above the submit button. */
  submitNotice?: ReactNode;
  preview: ReactNode;
  children?: ReactNode;
  postingMode: PostingMode;
  onPostingModeChange: (value: PostingMode) => void;
  onClear?: () => void;
  clearEnabled?: boolean;
  onCancel: () => void;
  cancelDisabled?: boolean;
  onSubmit: FormEventHandler<HTMLFormElement>;
  disabled: boolean;
  submitting: boolean;
  validating?: boolean;
  submitLabel?: string;
}) {
  const { copy } = useUiCopy();

  return (
    <div className="simplepost-visual">
      {header}
      <ComposerColumns>
        <form onSubmit={onSubmit} className="space-y-6">
          {onClear && (
            <div className="flex justify-end">
              <ComposerClearButton enabled={clearEnabled} onClick={onClear} />
            </div>
          )}

          {quote}
          {destinations}
          {content}
          {mediaOptions}

          {!hidePostingMode && <PostingModeChoice {...{ postingMode, onPostingModeChange, disablePostNow }} />}
          {postingMode === "schedule" && schedule}
          {platformOptions}
          {addons}
          {submitNotice}

          <div className="flex flex-wrap gap-x-4 gap-y-2 pt-4">
            <Button type="button" variant="outline" onClick={onCancel} disabled={cancelDisabled} className="flex-1">
              {copy("Cancel")}
            </Button>
            <Button type="submit" disabled={disabled || submitting} className="flex-1">
              {submitting
                ? postingMode === "now"
                  ? copy("Posting...")
                  : postingMode === "draft"
                    ? copy("Saving...")
                    : copy("Scheduling...")
                : postingMode === "draft"
                  ? (submitLabel ?? copy("Save Draft"))
                  : validating
                    ? copy("Validating...")
                    : postingMode === "now"
                      ? copy("Post Now")
                      : (scheduleLabel ?? copy("Schedule Post"))}
            </Button>
          </div>
        </form>

        <div className="lg:sticky lg:top-24 self-start space-y-4">
          {feedback}
          {preview}
        </div>

        {children}
      </ComposerColumns>
    </div>
  );
}

export function PostingModeChoice({
  postingMode,
  onPostingModeChange,
  disablePostNow,
}: {
  postingMode: PostingMode;
  onPostingModeChange: (mode: PostingMode) => void;
  disablePostNow?: boolean;
}) {
  const id = useId();
  const { copy } = useUiCopy();
  return (
    <div className="space-y-4">
      <Label id={id} className="text-sm font-medium">
        {copy("When to Post")}
      </Label>
      <RadioGroup
        aria-labelledby={id}
        value={postingMode}
        onValueChange={(value) => onPostingModeChange(value as PostingMode)}>
        <div className="flex items-center space-x-2">
          <RadioGroupItem className="peer" disabled={disablePostNow} value="now" id="post-now" />
          <Label
            htmlFor="post-now"
            className="font-normal cursor-pointer peer-disabled:opacity-50 peer-disabled:cursor-not-allowed">
            {copy("Post Now")}
          </Label>
        </div>
        <div className="flex items-center space-x-2">
          <RadioGroupItem value="schedule" id="post-schedule" />
          <Label htmlFor="post-schedule" className="font-normal cursor-pointer">
            {copy("Schedule for Later")}
          </Label>
        </div>
        <div className="flex items-center space-x-2">
          <RadioGroupItem value="draft" id="post-draft" />
          <Label htmlFor="post-draft" className="font-normal cursor-pointer">
            {copy("Save as Draft")}
          </Label>
        </div>
      </RadioGroup>
    </div>
  );
}
