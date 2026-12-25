"use client";

import type { ReactNode } from "react";

import { RefreshCw, X } from "lucide-react";

import { HelpLink } from "@/components/help-link";
import { Button } from "@/components/ui/button";
import { getPlatformName } from "@/components/visual/platforms";
import { platformHelpPath } from "@/lib/docs";
import { useUiTranslation } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
type AccountCredentialStatus = {
  state: string;
  severity: "ok" | "warning" | "error";
  label: string;
  message: string;
  affectedQueuedPosts?: number;
};

const credentialCopy = {
  unknown: { label: "checkCredentials", message: "credentialsUnknown" },
  refresh_unavailable: { label: "refreshUnavailable", message: "credentialsRefreshUnavailable" },
  reauth_required: { label: "reconnect", message: "credentialsReconnect" },
} as const;

export function AccountCardView({
  avatar,
  name,
  platform,
  connectedAt,
  email,
  credentialStatus,
  onOpenHelp,
  actions,
  children,
}: {
  children?: ReactNode;
  avatar: ReactNode;
  name: string;
  platform: string;
  connectedAt?: string;
  email?: string | null;
  credentialStatus?: AccountCredentialStatus;
  onOpenHelp?: (url: string) => void;
  actions: ReactNode;
}) {
  const { locale, t } = useUiTranslation();
  const status =
    credentialStatus?.severity === "ok" || credentialStatus?.state === "refreshing_soon" ? undefined : credentialStatus;
  const credentialLabel =
    status && Object.hasOwn(credentialCopy, status.state)
      ? credentialCopy[status.state as keyof typeof credentialCopy]
      : undefined;
  const affected = status?.affectedQueuedPosts ?? 0;
  return (
    <article className="simplepost-visual rounded-2xl border border-border bg-card p-5 card-accent-hover">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0 w-full sm:w-auto sm:flex-1">
          {avatar}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <h3 className="font-semibold text-base text-foreground wrap-anywhere">
                <bdi>{name}</bdi>
              </h3>
              {status && (
                <span
                  className={cn(
                    "inline-flex w-fit shrink-0 items-center rounded-md border px-1.5 py-0.5 text-xs font-medium uppercase tracking-[0.08em]",
                    status.severity === "error"
                      ? "border-destructive/20 bg-destructive/10 text-destructive"
                      : "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                  )}>
                  {credentialLabel ? t(credentialLabel.label) : status.label}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
              <span>{getPlatformName(platform)}</span>
              {connectedAt ? (
                <>
                  <span className="text-[#555555]">·</span>
                  <span>{t("connectedAt", { date: connectedAt })}</span>
                </>
              ) : null}
            </div>
            <HelpLink path={platformHelpPath(platform)} className="mt-2" onOpen={onOpenHelp}>
              {t("connectionHelp")}
            </HelpLink>
            {email && (
              <p className="text-xs text-muted-foreground mt-1 wrap-anywhere">
                <bdi>{email}</bdi>
              </p>
            )}
            {status && (
              <p className="text-xs text-muted-foreground mt-1 max-w-xl">
                {locale !== "en" && credentialLabel ? t(credentialLabel.message) : status.message}
              </p>
            )}
            {credentialStatus?.state === "reauth_required" && (
              <p role="status" className="text-xs text-destructive mt-1 max-w-xl">
                {affected > 0 ? t("queuedAccountImpact", { count: affected }) : t("reconnectBeforePosting")}{" "}
                {t("failedPostsReschedule")}
              </p>
            )}
          </div>
        </div>
        <div className="flex gap-2 shrink-0">{actions}</div>
      </div>
      {children}
    </article>
  );
}
export function AccountCardActions({ reconnect, disconnect }: { reconnect?: () => void; disconnect?: () => void }) {
  const { t } = useUiTranslation();
  return (
    <>
      {reconnect && (
        <Button variant="outline" size="sm" onClick={reconnect} aria-label={t("reconnect")} className="gap-1.5">
          <RefreshCw className="h-3 w-3" />
          <span className="hidden sm:inline">{t("reconnect")}</span>
        </Button>
      )}
      {disconnect && (
        <Button
          variant="outline"
          size="sm"
          onClick={disconnect}
          aria-label={t("disconnect")}
          className="gap-1.5 text-muted-foreground hover:text-destructive hover:border-destructive/40">
          <X className="h-3 w-3" />
          <span className="hidden sm:inline">{t("disconnect")}</span>
        </Button>
      )}
    </>
  );
}

export function AccountsHeading({ action }: { action: ReactNode }) {
  const { t } = useUiTranslation();
  return (
    <div className="simplepost-visual mb-6 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="section-kicker !mb-0">
          <span className="section-kicker-dot" />
          <span className="section-kicker-label">{t("accounts")}</span>
        </div>
        <span className="h-3 w-px bg-border" />
        <h1 className="text-xl font-semibold tracking-[-0.025em] text-foreground">{t("connectedAccounts")}</h1>
      </div>
      {action}
    </div>
  );
}
export function ConnectAccountsEmpty({
  action,
  title,
  description,
}: {
  action: ReactNode;
  title?: string;
  description?: string;
}) {
  const { t } = useUiTranslation();
  return (
    <section className="simplepost-visual rounded-2xl border border-dashed border-border bg-card p-8 text-center">
      <h2 className="text-base font-semibold mb-1.5">{title ?? t("noAccounts")}</h2>
      <p className="text-sm text-muted-foreground max-w-md mx-auto mb-6">{description ?? t("firstAccount")}</p>
      <div className="flex flex-wrap justify-center gap-2">{action}</div>
    </section>
  );
}
