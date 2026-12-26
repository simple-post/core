import { Repeat } from "lucide-react";

import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

/** Marks one of several scheduled repeats, or a post that schedules the next one after publishing. */
export function RepeatBadge({
  total,
  continues,
  className,
}: {
  total: number;
  continues: boolean;
  className?: string;
}) {
  const { copy } = useUiCopy();
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs text-muted-foreground", className)}>
      <Repeat className="size-3 shrink-0" />
      {continues || total < 2
        ? copy("Repeats after publishing")
        : copy("Repeats · {{count, number}} scheduled", { count: total })}
    </span>
  );
}
