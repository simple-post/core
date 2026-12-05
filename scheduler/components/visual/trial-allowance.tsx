import { cloneElement, type ReactElement } from "react";

import { AlertTriangle } from "lucide-react";

import { UiCopy } from "@/components/ui-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

/**
 * Remaining publishes at which a platform starts warning. Exact counts are not
 * worth the user's attention until they are nearly out, so nothing is shown
 * above this.
 */
export const LOW_REMAINING = 3;

/** Warns about platforms that are nearly out, without putting numbers on screen. */
export function LowAllowanceWarning({
  platforms,
  allUsedUp,
  className,
  planLink,
}: {
  platforms: string[];
  allUsedUp: boolean;
  className?: string;
  planLink: ReactElement<{ className?: string }>;
}) {
  const { copy, locale } = useUiCopy();
  if (platforms.length === 0) return null;

  const names = new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(platforms);

  return (
    <div className={cn("rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm", className)}>
      <div className="flex items-center gap-1.5 text-destructive">
        <AlertTriangle className="h-3.5 w-3.5" />
        <p className="font-medium">
          {allUsedUp
            ? copy("You have used all your free trial posts for {{platforms}}", { platforms: names })
            : copy("Almost all your free trial posts for {{platforms}} are used up", { platforms: names })}
        </p>
      </div>
      <p className="mt-1 text-muted-foreground">
        <UiCopy
          source="<part1>Choose a plan</part1> to keep posting there."
          components={{
            part1: cloneElement(planLink, { className: "font-medium text-primary hover:underline" }),
          }}
        />
      </p>
    </div>
  );
}
