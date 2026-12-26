"use client";

import type React from "react";
import { useCallback, useRef } from "react";

import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { LinkUtm } from "@/lib/link-utm/schema";
import type { getMainFieldCharCounterState } from "@/lib/message-length-ui";
import { splitThread, threadBudget } from "@/lib/posts/split-thread";
import type { MediaFile, ThreadSegment } from "@/types";

import { getClipboardImageFiles, MediaUpload, type MediaUploadHandle } from "./media-upload";
import { PostContentFields } from "./visual/post-content-fields";

type CharCounterState = ReturnType<typeof getMainFieldCharCounterState>;

export interface PostContentEditorProps {
  id: string;
  message: string;
  onMessageChange: (message: string) => void;
  media: MediaFile[];
  onMediaChange: (media: MediaFile[]) => void;
  /** Omit to hide follow-up posts, e.g. for a platform without threads. */
  thread?: {
    segments: ThreadSegment[];
    split?: { campaign?: LinkUtm | null; platforms: string[]; setReplies: (replies: ThreadSegment[]) => void };
    onAdd: () => void;
    onRemove: (index: number) => void;
    onMessageChange: (index: number, message: string) => void;
    onMediaChange: (index: number, media: MediaFile[]) => void;
    maxThreadSegments?: number | null;
    onUploadingChange?: (index: number, busy: boolean) => void;
  };
  uploadProps?: Pick<
    React.ComponentProps<typeof MediaUpload>,
    "storeFile" | "maxFiles" | "maxFileSize" | "acceptedTypes" | "pdfEnabled" | "allowPdf" | "onUploadingChange"
  >;
  maxTextLength?: number;
  charCounter?: CharCounterState;
  placeholder?: string;
  /** Called when pasted images start uploading, so callers can mark the form as touched. */
  onPasteMedia?: () => void;
}

/**
 * The post composer body: message, attached media, character budget, and
 * follow-up thread posts. Shared by the new, edit, and per-account pages so
 * they look and behave the same.
 */
export function PostContentEditorFields({
  id,
  message,
  onMessageChange,
  media,
  onMediaChange,
  thread,
  maxTextLength,
  charCounter,
  placeholder,
  onPasteMedia,
  uploadProps,
  videoTools,
}: PostContentEditorProps & { videoTools?: React.ReactNode }) {
  const { copy } = useUiCopy();
  const split = thread?.segments.length === 0 ? thread.split : undefined;
  const fits = split && threadBudget(split.platforms, media.length > 0, split.campaign);
  const mediaUploadRef = useRef<MediaUploadHandle | null>(null);
  const threadMediaRefs = useRef<Array<MediaUploadHandle | null>>([]);

  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>, uploader: MediaUploadHandle | null | undefined) => {
      const imageFiles = getClipboardImageFiles(event.clipboardData);
      if (imageFiles.length > 0) {
        onPasteMedia?.();
        void uploader?.processFiles(imageFiles);
      }
    },
    [onPasteMedia],
  );

  return (
    <PostContentFields
      id={id}
      message={message}
      onMessageChange={onMessageChange}
      placeholder={placeholder}
      onPaste={(event) => handlePaste(event, mediaUploadRef.current)}
      maxTextLength={maxTextLength}
      charCounter={charCounter}
      media={
        <div className="space-y-2">
          <MediaUpload
            {...uploadProps}
            postText={message}
            ref={mediaUploadRef}
            media={media}
            onMediaChange={onMediaChange}
            compact
          />
          {videoTools}
        </div>
      }
      splitAction={
        split && fits && !fits(message.trim(), true) ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              const result = splitThread(message, fits, thread?.maxThreadSegments);
              if (!result.parts) {
                toast.error(
                  result.error === "limit"
                    ? copy("This thread would have too many posts. Shorten it before splitting.")
                    : copy("A link or character is too long to fit in one post."),
                );
                return;
              }
              const [first, ...rest] = result.parts;
              onMessageChange(first);
              split.setReplies(rest.map((message) => ({ message })));
            }}>
            {copy("Split into thread")}
          </Button>
        ) : null
      }
      thread={
        thread && {
          thread: thread.segments,
          onAdd: thread.onAdd,
          onRemove: thread.onRemove,
          onMessageChange: thread.onMessageChange,
          maxThreadSegments: thread.maxThreadSegments,
          onPaste: (index, event) => handlePaste(event, threadMediaRefs.current[index]),
          renderMedia: (index) => (
            <MediaUpload
              {...uploadProps}
              pdfEnabled={false}
              allowPdf={false}
              postText={thread.segments[index].message || message}
              onUploadingChange={thread.onUploadingChange && ((busy) => thread.onUploadingChange?.(index, busy))}
              ref={(node) => {
                threadMediaRefs.current[index] = node;
              }}
              media={thread.segments[index].media ?? []}
              onMediaChange={(items) => thread.onMediaChange(index, items)}
              compact
            />
          ),
        }
      }
    />
  );
}
