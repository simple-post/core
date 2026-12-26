"use client";

import type { ComponentProps } from "react";

import { ThreadSegmentsEditor } from "@/components/thread-segments-editor";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { getMainFieldCharCounterState } from "@/lib/message-length-ui";

import { MessageComposer } from "./message-composer";

export function PostContentFields({
  splitAction,
  thread,
  placeholder,
  maxTextLength,
  charCounter,
  ...messageProps
}: Omit<ComponentProps<typeof MessageComposer>, "counter" | "maxLength"> & {
  splitAction?: React.ReactNode;
  thread?: ComponentProps<typeof ThreadSegmentsEditor>;
  maxTextLength?: number;
  charCounter?: ReturnType<typeof getMainFieldCharCounterState>;
}) {
  const { copy, locale } = useUiCopy();
  return (
    <div className="space-y-4">
      <MessageComposer
        {...messageProps}
        placeholder={placeholder ?? copy("What's on your mind?")}
        // Extra text stays in the field: the counter and the validation say how much to remove.
        aria-invalid={
          maxTextLength && charCounter && charCounter.numerator > charCounter.denominator ? true : undefined
        }
        counter={
          maxTextLength && charCounter ? (
            <>
              <span className={charCounter.countClassName}>
                {charCounter.numerator.toLocaleString(locale)}/{charCounter.denominator.toLocaleString(locale)}
              </span>
              {charCounter.showLongPostOnXHint ? (
                <span className="text-muted-foreground">{copy("Long X post")}</span>
              ) : null}
            </>
          ) : undefined
        }
      />
      {splitAction}
      {thread && <ThreadSegmentsEditor {...thread} />}
    </div>
  );
}
