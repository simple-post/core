"use client";

import { Globe } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { browserTimeZone, usePublishingTimeZone, useSavePublishingTimeZone } from "@/hooks/use-publishing-timezone";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

/** Says which timezone the slot times are in, and offers to align assistants with this browser. */
export function SlotTimeZone() {
  const { copy } = useUiCopy();
  const { data } = usePublishingTimeZone();
  const save = useSavePublishingTimeZone();
  const zone = browserTimeZone();
  const differs = data?.timeZoneConfirmed && data.timeZone !== zone;
  return (
    <div className="space-y-2 text-sm text-muted-foreground">
      <p className="flex items-start gap-2">
        <Globe className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{copy("Times are in {{timeZone}}.", { timeZone: zone })}</span>
      </p>
      {differs && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-foreground">
          <p className="min-w-0 flex-1 basis-60">
            {copy("ChatGPT and other assistants read these slots in {{timeZone}}, so their times are different.", {
              timeZone: data.timeZone,
            })}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={save.isPending}
            onClick={() =>
              save.mutate(zone, {
                onSuccess: () => toast.success(copy("Timezone saved")),
                onError: (error) => toast.error(error.message),
              })
            }>
            {copy("Use {{timeZone}} everywhere", { timeZone: zone })}
          </Button>
        </div>
      )}
    </div>
  );
}
