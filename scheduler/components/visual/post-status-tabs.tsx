"use client";

import type { ReactNode } from "react";

import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

import { TabsList, TabsTrigger } from "../ui/tabs";
const TIMELINE_TAB_TRIGGER_CLASS =
  "h-14 min-w-0 flex-col gap-1 rounded-lg px-1 font-sans normal-case tracking-normal after:hidden data-[state=active]:bg-secondary data-[state=active]:shadow-sm sm:h-10 sm:flex-row sm:gap-2 sm:rounded-none sm:px-3 sm:font-mono sm:uppercase sm:tracking-[0.12em] sm:after:block sm:data-[state=active]:bg-transparent sm:data-[state=active]:shadow-none";

export function PostStatusTabs({
  items,
  disabled = false,
  ariaLabel,
  wrapOnMobile = false,
}: {
  items: Array<{ id: string; label: string; icon: ReactNode; badge?: ReactNode }>;
  disabled?: boolean;
  ariaLabel?: string;
  wrapOnMobile?: boolean;
}) {
  const { copy } = useUiCopy();
  return (
    <TabsList
      aria-label={ariaLabel ?? copy("Post status")}
      className={cn(
        "simplepost-visual mb-6 grid h-auto w-full items-stretch gap-1 rounded-xl border border-border bg-card p-1 sm:inline-flex sm:h-10 sm:w-auto sm:items-center sm:justify-start sm:rounded-none sm:border-x-0 sm:border-t-0 sm:bg-transparent sm:p-0",
        wrapOnMobile ? "grid-cols-2" : "grid-flow-col auto-cols-fr",
      )}>
      {items.map((item) => (
        <TabsTrigger
          key={item.id}
          value={item.id}
          disabled={disabled}
          className={cn(
            TIMELINE_TAB_TRIGGER_CLASS,
            wrapOnMobile &&
              "max-sm:h-auto max-sm:min-h-10 max-sm:flex-row max-sm:justify-start max-sm:gap-1.5 max-sm:whitespace-normal max-sm:px-2.5 max-sm:text-start max-sm:[&:last-child:nth-child(odd)]:col-span-2",
          )}>
          {item.icon}
          {wrapOnMobile ? <span className="min-w-0 wrap-anywhere max-sm:flex-1">{item.label}</span> : item.label}
          {item.badge}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}
