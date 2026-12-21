import type { ReactNode } from "react";

import { CalendarDays } from "lucide-react";

import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export function PostsDashboardBody({
  notices,
  filters,
  calendar,
  children,
}: {
  notices?: ReactNode;
  /** Optional controls between the heading and the calendar (for example category chips). */
  filters?: ReactNode;
  calendar: ReactNode;
  children: ReactNode;
}) {
  const { copy } = useUiCopy();
  return (
    <div className="simplepost-visual">
      {notices}

      <section className="animate-reveal animate-reveal-delay-1">
        <div className="mb-4 flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-primary">
            <CalendarDays className="h-3.5 w-3.5" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{copy("Posts")}</h1>
        </div>
        {filters ? <div className="mb-4">{filters}</div> : null}
        {calendar}
      </section>

      <section className="mt-8 animate-reveal animate-reveal-delay-2">{children}</section>
    </div>
  );
}

export function EmptyPosts({ type }: { type: "drafts" | "scheduled" | "posted" | "past" | "failed" }) {
  const { copy } = useUiCopy();
  return (
    <div className="simplepost-visual border border-dashed border-border rounded-2xl p-12 text-center bg-card">
      <p className="text-sm text-muted-foreground">
        {type === "drafts"
          ? copy("No drafts yet.")
          : type === "scheduled"
            ? copy("No scheduled posts yet.")
            : type === "failed"
              ? copy("No failed posts.")
              : copy("No published posts yet.")}
      </p>
    </div>
  );
}
