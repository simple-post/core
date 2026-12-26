"use client";

import { BarChart3, Inbox } from "lucide-react";

import { PlatformIcon, PlatformIconBadge } from "@/components/platform-icons";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { getPlatformName } from "@/components/visual/platforms";
import { SectionLink as Link } from "@/components/visual/section-link";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { PlatformSupport, SupportFeature } from "@/lib/platform-support";
import { cn } from "@/lib/utils";

/** A grayed-out dashed marker for a platform that is not available yet. Hover or focus explains why. */
export function ComingSoonPlatform({ platform, labelled = false }: { platform: string; labelled?: boolean }) {
  const { copy } = useUiCopy();
  const name = getPlatformName(platform);
  const message = copy("{{platform}} is coming soon", { platform: name });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          tabIndex={0}
          aria-label={message}
          data-coming-soon={platform}
          className={cn(
            "inline-flex h-9 cursor-default items-center justify-center gap-2 rounded-full border border-dashed border-muted-foreground/50 text-muted-foreground opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
            labelled ? "px-3 text-sm" : "size-9",
          )}>
          <PlatformIcon platform={platform} className="text-[17px]" />
          {labelled && <span>{name}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent>{message}</TooltipContent>
    </Tooltip>
  );
}

function useNames() {
  const { locale } = useUiCopy();
  const list = new Intl.ListFormat(locale, { style: "long", type: "conjunction" });
  return (platforms: string[]) => list.format(platforms.map((platform) => getPlatformName(platform)));
}

/** One line under the platform filter: what works today and what is coming. */
export function PlatformSupportCaption({ support, className }: { support: PlatformSupport; className?: string }) {
  const { copy } = useUiCopy();
  const names = useNames();
  if (support.supported.length === 0 && support.comingSoon.length === 0) return null;
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      {support.supported.length > 0 && (
        <span>{copy("Works with {{platforms}}.", { platforms: names(support.supported) })} </span>
      )}
      {support.comingSoon.length > 0 && (
        <span>{copy("Coming soon: {{platforms}}.", { platforms: names(support.comingSoon) })}</span>
      )}
    </p>
  );
}

/** Shown instead of an empty dashboard when no connected account can use the feature yet. */
export function PlatformSupportPanel({
  feature,
  support,
  workspaceId,
}: {
  feature: SupportFeature;
  support: PlatformSupport;
  workspaceId?: string;
}) {
  const { copy } = useUiCopy();
  const available = support.supported.length > 0;
  const Icon = feature === "analytics" ? BarChart3 : Inbox;
  const heading = available
    ? feature === "analytics"
      ? copy("Analytics works with these platforms")
      : copy("Inbox works with these platforms")
    : feature === "analytics"
      ? copy("Analytics is coming soon")
      : copy("Inbox is coming soon");
  return (
    <section aria-labelledby={`${feature}-support`} className="rounded-2xl border border-border bg-card p-6 sm:p-8">
      <div className="flex items-start gap-3">
        <Icon className="mt-1 size-5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-5">
          <div>
            <h2 id={`${feature}-support`} className="text-base font-semibold">
              {heading}
            </h2>
            {available && (
              <p className="mt-1 text-sm text-muted-foreground">
                {copy("Connect an account on one of them to get started.")}
              </p>
            )}
          </div>
          {available && (
            <div className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {copy("Available now")}
              </h3>
              <ul className="flex flex-wrap gap-2">
                {support.supported.map((platform) => (
                  <li
                    key={platform}
                    className="inline-flex h-9 items-center gap-2 rounded-full border border-border bg-background pe-3 ps-1.5 text-sm font-medium">
                    <PlatformIconBadge platform={platform} className="size-6 border-0" iconClassName="text-xs" />
                    {getPlatformName(platform)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {support.comingSoon.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {copy("Coming soon")}
              </h3>
              <ul className="flex flex-wrap gap-2">
                {support.comingSoon.map((platform) => (
                  <li key={platform}>
                    <ComingSoonPlatform platform={platform} labelled />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {available && (
            <Button asChild size="sm">
              <Link href={workspaceHref("/accounts", workspaceId)}>{copy("Manage accounts")}</Link>
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

/** Shown when every selected platform has no analytics yet, for example from an assistant's YouTube link. */
export function PlatformAnalyticsUnavailable({ platforms, onShowAll }: { platforms: string[]; onShowAll: () => void }) {
  const { copy } = useUiCopy();
  const names = useNames();
  return (
    <section
      aria-labelledby="analytics-unavailable"
      className="space-y-4 rounded-2xl border border-border bg-card p-6 sm:p-8">
      <div className="flex items-center gap-2">
        {platforms.map((platform) => (
          <PlatformIconBadge key={platform} platform={platform} className="size-8" />
        ))}
        <h2 id="analytics-unavailable" className="text-base font-semibold">
          {copy("{{platforms}} analytics are not available yet", { platforms: names(platforms) })}
        </h2>
      </div>
      <p className="text-sm text-muted-foreground">
        {copy("Publishing works as usual. For now, check views and other numbers on the platform itself.")}
      </p>
      <div className="flex flex-wrap gap-2">
        {platforms.includes("youtube") && (
          <Button asChild size="sm">
            <a href="https://studio.youtube.com/" target="_blank" rel="noopener noreferrer">
              {copy("Open YouTube Studio")}
            </a>
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={onShowAll}>
          {copy("Show all platforms")}
        </Button>
      </div>
    </section>
  );
}
