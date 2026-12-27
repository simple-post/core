"use client";

import { Images, Loader2 } from "lucide-react";

import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export const mediaAddStripClassName =
  "relative flex items-center gap-2 px-3 py-2 border border-dashed rounded-lg transition-colors";

export function MediaAddStripLabel({
  uploading = false,
  allowPdf = false,
  fromDevice = false,
}: {
  uploading?: boolean;
  allowPdf?: boolean;
  /** Set when a "Choose from Media" button sits beside the strip. */
  fromDevice?: boolean;
}) {
  const { copy } = useUiCopy();
  let idleLabel = copy("Add media");
  if (allowPdf) {
    idleLabel = copy("Add media or PDF");
  } else if (fromDevice) {
    idleLabel = copy("Upload from device");
  }
  return (
    <>
      {uploading ? (
        <Loader2 className="h-3.5 w-3.5 text-muted-foreground animate-spin shrink-0" />
      ) : (
        <Images className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
      )}
      <span className="text-xs text-muted-foreground">{uploading ? copy("Uploading…") : idleLabel}</span>
    </>
  );
}
