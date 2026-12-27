"use client";

import { useEffect, useState } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, X } from "lucide-react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { claimCorner, cornerClaimedBy, useDialogOpen } from "@/lib/feedback/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";
import type { WhatsNewEntry } from "@/lib/whats-new/release-notes";

export const WHATS_NEW_QUERY_KEY = ["whats-new"] as const;
const MAJOR_CARD_PREFIX = "simplepost:whats-new:card:";

interface WhatsNewResponse {
  entries: WhatsNewEntry[];
  unseenCount: number;
  seenAt: string | null;
}

function cardShown(id: string): boolean {
  try {
    return Boolean(window.localStorage.getItem(MAJOR_CARD_PREFIX + id));
  } catch {
    return true;
  }
}

function rememberCard(id: string) {
  try {
    window.localStorage.setItem(MAJOR_CARD_PREFIX + id, "1");
  } catch {
    // Without storage the card simply does not come back this session.
  }
}

/** Bell button in the app header: unread dot, small popover, and at most one corner card for a major release. */
export function WhatsNewButton() {
  const { copy, locale } = useUiCopy();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState<Set<string>>(new Set());
  const [card, setCard] = useState<WhatsNewEntry | null>(null);
  const dialogOpen = useDialogOpen();
  const { data, isPending } = useQuery({
    queryKey: WHATS_NEW_QUERY_KEY,
    staleTime: 10 * 60_000,
    queryFn: async (): Promise<WhatsNewResponse> => {
      const response = await fetch("/api/v1/whats-new?surface=web", { cache: "no-store" });
      if (!response.ok) throw new Error("What's New unavailable");
      return response.json();
    },
  });
  const unseen = data?.unseenCount ?? 0;

  useEffect(() => {
    const major = data?.entries.find((entry) => entry.unseen && entry.importance === "major");
    if (!major || cardShown(major.id) || cornerClaimedBy()) return;
    const timer = window.setTimeout(() => {
      if (cardShown(major.id) || !claimCorner("whats-new")) return;
      rememberCard(major.id);
      setCard(major);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [data]);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next || !data) return;
    setCard(null);
    setHighlight(new Set(data.entries.filter((entry) => entry.unseen).map((entry) => entry.id)));
    if (unseen > 0) {
      void fetch("/api/v1/whats-new/seen", { method: "POST" })
        .then(() =>
          queryClient.setQueryData<WhatsNewResponse>(WHATS_NEW_QUERY_KEY, (current) =>
            current
              ? { ...current, unseenCount: 0, entries: current.entries.map((entry) => ({ ...entry, unseen: false })) }
              : current,
          ),
        )
        .catch(() => undefined);
    }
  }

  if (isPending) return <span aria-hidden className="size-11 lg:size-9" />;
  if (!data || data.entries.length === 0) return null;
  const label = unseen > 0 ? copy("What's new, unread updates") : copy("What's new");
  const formatDate = (date: string) =>
    new Date(`${date}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });

  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            aria-label={label}
            title={label}
            className="relative size-11 px-0 motion-reduce:transition-none lg:size-9">
            <Bell className="size-4" aria-hidden />
            {unseen > 0 && (
              <span
                aria-hidden
                className="absolute end-2 top-2 size-2 rounded-full bg-red-500 ring-2 ring-background lg:end-1.5 lg:top-1.5"
              />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="simplepost-visual w-[min(22rem,calc(100vw-1.5rem))] p-0 motion-reduce:animate-none">
          <div className="border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold text-foreground">{copy("What's new")}</h2>
          </div>
          <ul className="max-h-[min(26rem,70vh)] divide-y divide-border overflow-y-auto">
            {data.entries.map((entry) => (
              <li key={entry.id} className="px-4 py-3">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <time dateTime={entry.date}>{formatDate(entry.date)}</time>
                  {highlight.has(entry.id) && (
                    <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                      {copy("New")}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-sm font-medium text-foreground">{entry.title}</p>
                <p className="mt-0.5 text-sm leading-5 text-muted-foreground">{entry.summary}</p>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
      {card &&
        !open &&
        !dialogOpen &&
        createPortal(
          <section
            aria-labelledby="whats-new-card-title"
            className={cn(
              "simplepost-visual fixed bottom-4 end-4 z-40 w-[min(23rem,calc(100vw-2rem))] rounded-2xl border border-border bg-card p-4 text-start shadow-xl motion-safe:animate-reveal",
            )}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-medium text-primary">
                  <Bell className="size-3.5" aria-hidden />
                  {copy("New in SimplePost")}
                </p>
                <p id="whats-new-card-title" className="mt-1 text-sm font-semibold text-foreground">
                  {card.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCard(null)}
                aria-label={copy("Dismiss")}
                title={copy("Dismiss")}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                <X className="size-4" aria-hidden />
              </button>
            </div>
            <p className="mt-1.5 text-sm leading-5 text-muted-foreground">{card.summary}</p>
            <div className="mt-3 flex justify-end">
              <Button type="button" size="sm" variant="outline" onClick={() => onOpenChange(true)}>
                {copy("See what's new")}
              </Button>
            </div>
          </section>,
          document.body,
        )}
    </>
  );
}
