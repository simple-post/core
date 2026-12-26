"use client";

import { useEffect, useRef, useState, type ClipboardEvent, type ReactNode } from "react";

import { Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { ThreadSegment } from "@/types";

interface ThreadSegmentsEditorProps {
  thread: ThreadSegment[];
  onAdd: () => void;
  onRemove: (index: number) => void;
  onMessageChange: (index: number, message: string) => void;
  onPaste?: (index: number, event: ClipboardEvent<HTMLTextAreaElement>) => void;
  maxThreadSegments?: number | null;
  renderMedia: (index: number) => ReactNode;
}

/** Follow-up posts after a root message, shared by the common composer and per-account customization. */
export function ThreadSegmentsEditor({
  thread,
  onAdd,
  onRemove,
  onMessageChange,
  onPaste,
  maxThreadSegments,
  renderMedia,
}: ThreadSegmentsEditorProps) {
  const { copy } = useUiCopy();
  // Replies can be appended or removed while files are uploading. Keep each
  // uploader mounted on its original reply, even when its index changes.
  const [retainedKeys, setRetainedKeys] = useState<number[]>([]);
  const keys = retainedKeys.slice(0, thread.length);
  while (keys.length < thread.length) keys.push((keys.at(-1) ?? -1) + 1);
  const lastField = useRef<HTMLTextAreaElement>(null);
  const focusAdded = useRef(false);
  // Typing continues in the post that was just added.
  useEffect(() => {
    if (!focusAdded.current) return;
    focusAdded.current = false;
    lastField.current?.focus();
  }, [thread.length]);
  const atLimit = maxThreadSegments != null && thread.length + 1 >= maxThreadSegments;

  return (
    <>
      {thread.length > 0 && (
        <div className="space-y-0">
          {thread.map((segment, index) => (
            <div key={keys[index]} className="flex gap-3">
              <div className="flex flex-col items-center pt-1">
                <div className="w-px bg-border flex-1" />
              </div>
              <div className="flex-1 space-y-2 pb-4 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-mono uppercase tracking-[0.08em] text-muted-foreground">
                    {copy("Post {{index, number}}", { index: index + 2 })}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                    aria-label={copy("Remove post {{index, number}}", { index: index + 2 })}
                    onClick={() => {
                      setRetainedKeys(keys.filter((_, i) => i !== index));
                      onRemove(index);
                    }}>
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <Textarea
                  ref={index === thread.length - 1 ? lastField : undefined}
                  aria-label={copy("Post {{index, number}}", { index: index + 2 })}
                  placeholder={copy("Continue your thread…")}
                  value={segment.message}
                  onChange={(e) => onMessageChange(index, e.target.value)}
                  onPaste={onPaste && ((event) => onPaste(index, event))}
                  className="min-h-20 resize-none text-sm"
                />
                {renderMedia(index)}
              </div>
            </div>
          ))}
        </div>
      )}

      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-2 text-muted-foreground"
        disabled={atLimit}
        onClick={() => {
          focusAdded.current = true;
          onAdd();
        }}>
        <Plus className="h-3.5 w-3.5" />
        {atLimit ? copy("Thread limit ({{limit, number}})", { limit: maxThreadSegments ?? 0 }) : copy("Add to thread")}
      </Button>
    </>
  );
}
