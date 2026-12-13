"use client";

import { LoaderCircle } from "lucide-react";

import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";

export function VideoProgressDialog({
  open,
  title,
  progress,
  cancelLabel,
  onCancel,
}: {
  open: boolean;
  title: string;
  progress?: string;
  cancelLabel?: string;
  onCancel?: () => void;
}) {
  return (
    <Dialog open={open}>
      <DialogContent
        overlayClassName="z-[60]"
        className="z-[60] sm:max-w-sm"
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          onCancel?.();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}>
        <DialogTitle className="flex items-center gap-2">
          <LoaderCircle className="size-5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
          {title}
        </DialogTitle>
        {progress ? (
          <DialogDescription role="status" aria-atomic="true">
            {progress}
          </DialogDescription>
        ) : (
          <DialogDescription className="sr-only">{title}</DialogDescription>
        )}
        {onCancel && (
          <Button type="button" variant="outline" size="sm" className="justify-self-end" onClick={onCancel}>
            {cancelLabel}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
