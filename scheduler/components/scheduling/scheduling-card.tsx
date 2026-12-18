import type { ReactNode } from "react";

import { Card } from "@/components/ui/card";

/**
 * Settings card for the BIGBANG scheduling sections. The "workspace" variant
 * matches the team workspace settings cards, "page" the personal Settings page.
 */
export function SchedulingCard({
  id,
  title,
  description,
  icon,
  variant,
  children,
}: {
  id?: string;
  title: string;
  description?: string;
  icon?: ReactNode;
  variant: "page" | "workspace";
  children: ReactNode;
}) {
  if (variant === "workspace") {
    return (
      <Card id={id} className="scroll-mt-28 gap-4 px-5 sm:px-6 lg:scroll-mt-20">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {children}
      </Card>
    );
  }
  return (
    <section id={id} className="rounded-xl border border-border bg-card p-4 animate-reveal animate-reveal-delay-2">
      <div className="flex items-center gap-2">
        {icon}
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      </div>
      {description ? <p className="mt-1.5 text-xs text-muted-foreground">{description}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}
