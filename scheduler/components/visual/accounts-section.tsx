"use client";

import type { ReactNode } from "react";

import { Plus } from "lucide-react";

import { HelpLink } from "@/components/help-link";
import { PlatformIconBadge } from "@/components/platform-icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { AccountsHeading, ConnectAccountsEmpty } from "./account-card";
import { AccountPlatformPicker } from "./account-platform-picker";
import { getPlatformName, type SocialPlatform } from "./platforms";

export function AccountsSection({
  action,
  platforms,
  showPicker,
  onConnect,
  onTogglePicker,
  connectingPlatform,
  loading,
  failed,
  onRetry,
  empty,
  emptyAction,
  onOpenLink,
  children,
}: {
  action?: ReactNode;
  platforms: readonly SocialPlatform[];
  showPicker: boolean;
  onConnect: (platform: string) => void;
  onTogglePicker?: () => void;
  connectingPlatform?: string;
  loading: boolean;
  failed: boolean;
  onRetry?: () => void;
  empty: boolean;
  emptyAction?: ReactNode;
  onOpenLink?: (url: string) => void;
  children: ReactNode;
}) {
  const { copy } = useUiCopy();
  const { t } = useUiTranslation();
  return (
    <section>
      <AccountsHeading
        action={
          action ??
          (onTogglePicker && (
            <Button
              size="sm"
              className="gap-2"
              onClick={onTogglePicker}
              aria-expanded={showPicker}
              aria-controls={showPicker ? "connect-platforms" : undefined}>
              <Plus className="size-4" />
              {t("connectAccount")}
            </Button>
          ))
        }
      />
      <HelpLink path="/accounts" onOpen={onOpenLink} className="mb-4">
        {t("connectionRequirements")}
      </HelpLink>
      {showPicker && (
        <AccountPlatformPicker
          platforms={platforms}
          connectingPlatform={connectingPlatform}
          onSelect={onConnect}
          onOpenLink={onOpenLink}
        />
      )}
      {failed && (
        <div className="mb-4 flex items-center gap-3">
          <p role="alert" className="text-sm text-destructive">
            {copy("Failed to fetch accounts")}
          </p>
          {onRetry && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              {t("retry")}
            </Button>
          )}
        </div>
      )}
      {loading ? (
        <div className="space-y-3" role="status" aria-label={t("loading")}>
          {[1, 2, 3].map((row) => (
            <div
              key={row}
              className="flex items-center gap-4 rounded-2xl border border-border bg-card p-5 motion-safe:animate-pulse"
              aria-hidden>
              <div className="size-12 rounded-lg bg-secondary" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-1/3 rounded bg-secondary" />
                <div className="h-3 w-1/2 rounded bg-secondary" />
              </div>
            </div>
          ))}
        </div>
      ) : empty ? (
        !failed && !showPicker && <ConnectAccountsEmpty action={emptyAction} />
      ) : (
        <div className="space-y-3 animate-reveal animate-reveal-delay-1">{children}</div>
      )}
    </section>
  );
}

export function ConnectingAccountDialog({ platform, reconnecting }: { platform?: string; reconnecting?: boolean }) {
  const { copy } = useUiCopy();
  const name = getPlatformName(platform ?? "");
  return (
    <Dialog open={Boolean(platform)}>
      <DialogContent
        className="p-5 sm:max-w-sm"
        showCloseButton={false}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}>
        <div className="flex items-center gap-4">
          <div className="relative flex size-12 shrink-0 items-center justify-center" aria-hidden>
            <span className="absolute inset-0 rounded-full border-2 border-primary/20 border-t-primary motion-safe:animate-spin" />
            <PlatformIconBadge platform={platform ?? ""} className="size-9 border-0" iconClassName="text-base" />
          </div>
          <DialogHeader className="min-w-0 gap-1 text-start">
            <DialogTitle>
              {reconnecting
                ? copy("Reconnect {{platform}}", { platform: name })
                : copy("Opening {{platform}}", { platform: name })}
            </DialogTitle>
            <DialogDescription>
              {copy("Finish on {{platform}} to return to SimplePost.", { platform: name })}
            </DialogDescription>
          </DialogHeader>
        </div>
      </DialogContent>
    </Dialog>
  );
}
