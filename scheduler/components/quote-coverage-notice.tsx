"use client";

import { TriangleAlert } from "lucide-react";

import { getPlatformName } from "@/components/visual/platforms";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

/** Warns before publishing about destinations where the quote cannot be attached. */
export function QuoteCoverageNotice({ missingPlatforms }: { missingPlatforms: string[] }) {
  const { copy, locale } = useUiCopy();
  if (missingPlatforms.length === 0) return null;
  return (
    <p role="status" className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>
        {copy("The quoted post is not on {{platforms}}. A regular post without the quote will be published there.", {
          platforms: new Intl.ListFormat(locale, { type: "disjunction" }).format(
            missingPlatforms.map((platform) => getPlatformName(platform)),
          ),
        })}
      </span>
    </p>
  );
}
