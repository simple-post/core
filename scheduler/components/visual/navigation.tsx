import type { ReactNode } from "react";

import { BarChart3, ExternalLink, Images, Inbox, LayoutGrid, Rows3, Users } from "lucide-react";

import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

export function SimplePostBrand({ logoSrc, showName = true }: { logoSrc: string; showName?: boolean }) {
  return (
    <span className="simplepost-visual flex shrink-0 items-center gap-2">
      <img src={logoSrc} alt="" className="h-7 w-7 drop-shadow-lg" />
      {showName && (
        <span className="hidden font-mono text-sm font-medium tracking-tight text-foreground sm:inline">
          SimplePost
        </span>
      )}
    </span>
  );
}
export function WorkspaceHeader({
  brand,
  switcher,
  navigation,
  actions,
}: {
  brand: ReactNode;
  switcher?: ReactNode;
  navigation?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="simplepost-visual mx-auto flex max-w-6xl flex-wrap items-center gap-x-1 gap-y-1 px-3 py-1.5 lg:h-14 lg:flex-nowrap lg:gap-2 lg:px-6 lg:py-0">
      {brand}
      <div className="min-w-0 flex-1 lg:flex-initial">{switcher}</div>
      <div className="hidden lg:contents">{navigation}</div>
      <div className="ms-auto flex shrink-0 items-center gap-1.5 lg:gap-2">{actions}</div>
      <div className="contents lg:hidden">{navigation}</div>
    </div>
  );
}

export type WorkspaceSection = "posts" | "analytics" | "accounts" | "inbox" | "feed" | "media";

export function WorkspaceNavigation({
  active,
  renderItem,
  showAnalytics = false,
  includeInbox = false,
  includeMedia = false,
  mediaOpensWeb = false,
  includeFeed = false,
  feedUnread = 0,
  includeAccounts = true,
  mobileBar = false,
}: {
  active: WorkspaceSection | null;
  renderItem: (props: { id: WorkspaceSection; label: string; className: string; children: ReactNode }) => ReactNode;
  showAnalytics?: boolean;
  includeInbox?: boolean;
  /** The personal Feed pilot. */
  includeMedia?: boolean;
  /** The ChatGPT app has no library of its own; say so before the web app opens. */
  mediaOpensWeb?: boolean;
  includeFeed?: boolean;
  feedUnread?: number;
  includeAccounts?: boolean;
  /** Give the web app navigation its own labeled row on phones and tablets. */
  mobileBar?: boolean;
}) {
  const { t } = useUiTranslation();
  const { copy } = useUiCopy();
  return (
    <nav
      className={cn(
        "simplepost-visual",
        mobileBar
          ? "grid w-full auto-cols-fr grid-flow-col gap-1 lg:ms-1 lg:flex lg:w-auto lg:items-center"
          : "flex items-center gap-0.5 sm:ms-3 sm:gap-1",
      )}
      aria-label={t("workspaceSections")}>
      {[
        { id: "posts" as const, label: t("posts"), Icon: LayoutGrid },
        ...(includeMedia ? [{ id: "media" as const, label: copy("Media"), Icon: Images }] : []),
        ...(includeInbox ? [{ id: "inbox" as const, label: copy("Inbox"), Icon: Inbox }] : []),
        ...(includeFeed ? [{ id: "feed" as const, label: copy("Feed"), Icon: Rows3 }] : []),
        ...(showAnalytics ? [{ id: "analytics" as const, label: t("analytics"), Icon: BarChart3 }] : []),
        ...(includeAccounts ? [{ id: "accounts" as const, label: t("accounts"), Icon: Users }] : []),
      ].map(({ id, label, Icon }) => (
        <span key={id} className={mobileBar ? "min-w-0" : undefined}>
          {renderItem({
            id,
            label: id === "media" && mediaOpensWeb ? `${label} · ${copy("Opens in the SimplePost web app")}` : label,
            className: cn(
              "items-center rounded-lg font-medium transition-colors",
              mobileBar
                ? "relative flex min-h-11 w-full flex-col justify-center gap-0.5 px-1.5 text-[11px] lg:inline-flex lg:h-9 lg:min-h-0 lg:w-auto lg:flex-row lg:gap-2 lg:px-2.5 lg:text-sm"
                : "inline-flex h-9 gap-2 px-1.5 text-sm sm:px-3",
              active === id
                ? "bg-secondary text-foreground"
                : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
            ),
            children: (
              <>
                <span className="relative">
                  <Icon className="size-4 shrink-0" aria-hidden />
                  {id === "feed" && feedUnread > 0 && (
                    <span className="absolute -top-1.5 -end-2.5 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] leading-4 font-semibold text-primary-foreground">
                      {feedUnread > 99 ? "99+" : feedUnread}
                      <span className="sr-only"> {copy("Unread: {{count}}", { count: feedUnread })}</span>
                    </span>
                  )}
                </span>
                <span className={mobileBar ? "min-w-0 max-w-full truncate" : "hidden sm:inline"}>{label}</span>
                {id === "media" && mediaOpensWeb && (
                  <ExternalLink className="size-3 shrink-0 max-lg:absolute max-lg:end-1 max-lg:top-1" aria-hidden />
                )}
              </>
            ),
          })}
        </span>
      ))}
    </nav>
  );
}
