"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { ConnectionReturn, connectionReturnPlatform } from "@/components/accounts/connection-return";
import { ActivationAnalytics } from "@/components/activation-analytics";
import { SubscriptionGate } from "@/components/billing/subscription-gate";
import { WebMcpProvider } from "@/components/create-post-webmcp";
import { LoginForm } from "@/components/login-form";
import { MediaUploads } from "@/components/media-library/uploads";
import { PartnerUserContext, MediaContext } from "@/components/partner-context";
import { ScheduleCalendarProvider } from "@/components/schedule-calendar-context";
import { TimeZoneSync } from "@/components/scheduling/time-zone-sync";
import { ConfirmProvider } from "@/components/ui/confirm";
import { SectionLinkComponent } from "@/components/visual/section-link";
import { useFeatures } from "@/hooks/use-features";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useLoginSession } from "@/lib/auth/use-login-session";
import { useUiTranslation } from "@/lib/i18n/client";
import { SavedUiPreferenceSync } from "@/lib/i18n/saved-preference-sync";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import {
  COMPLIMENTARY_INVITE_FRESH_MS,
  COMPLIMENTARY_INVITE_SAVED_AT_KEY,
  COMPLIMENTARY_INVITE_STORAGE_KEY,
} from "@/lib/invites/constants";

async function parseApiError(response: Response, copy: SourceCopy): Promise<string> {
  const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  return data.error || data.message || copy("Request failed with status {{status}}", { status: response.status });
}

function InviteRedemptionGate({ userId, children }: { userId: string; children: ReactNode }) {
  const { copy } = useUiCopy();
  const copyRef = useRef(copy);
  useEffect(() => {
    copyRef.current = copy;
  }, [copy]);
  const [redeeming, setRedeeming] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setRedeeming(true);

    async function redeemStoredInvite() {
      const copy: SourceCopy = (source, values) => copyRef.current(source, values);
      const code = window.localStorage.getItem(COMPLIMENTARY_INVITE_STORAGE_KEY);
      if (!code) {
        setRedeeming(false);
        return;
      }

      const savedAt = Number(window.localStorage.getItem(COMPLIMENTARY_INVITE_SAVED_AT_KEY));
      const justOpened = Date.now() - savedAt < COMPLIMENTARY_INVITE_FRESH_MS;
      let rejected = false;
      try {
        const response = await fetch("/api/invites/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });

        if (!response.ok) {
          const message = await parseApiError(response, copy);
          if (response.status < 500) {
            rejected = true;
            window.localStorage.removeItem(COMPLIMENTARY_INVITE_STORAGE_KEY);
          }
          throw new Error(message);
        }

        window.localStorage.removeItem(COMPLIMENTARY_INVITE_STORAGE_KEY);
        if (!cancelled) {
          toast.success(copy("Complimentary access activated"));
        }
      } catch (error) {
        if (!cancelled && (justOpened || !rejected)) {
          toast.error(error instanceof Error ? error.message : copy("Could not activate complimentary access"));
        }
      } finally {
        if (!cancelled) {
          setRedeeming(false);
        }
      }
    }

    void redeemStoredInvite();

    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (redeeming) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
          {copy("Activating complimentary access…")}{" "}
        </div>
      </div>
    );
  }

  return children;
}

const media = {
  Picker: dynamic(() => import("@/components/media-library/library").then((m) => m.MediaPicker)),
  save: (workspaceId: string | null) => async (file: File, sourceUrl: string) => {
    const { saveToMedia } = await import("@/components/media-library/client");
    return saveToMedia(file, undefined, undefined, undefined, sourceUrl, workspaceId);
  },
};

function PartnerAccess({
  userId,
  avatar,
  children,
}: {
  userId: string;
  avatar?: string | null;
  children: React.ReactNode;
}) {
  const { hasFeature } = useFeatures();
  const { id: workspaceId } = useWorkspaceScope();
  const cache = workspaceId ? userId + "/team/" + workspaceId : userId;
  return (
    <PartnerUserContext.Provider value={hasFeature("PARTNER_CONNECTION") ? userId : null}>
      <MediaContext.Provider
        value={
          hasFeature("MEDIA")
            ? { Picker: media.Picker, save: media.save(workspaceId), userId: cache, workspaceId, avatar }
            : null
        }>
        {hasFeature("MEDIA") ? (
          <MediaUploads key={cache} userId={cache}>
            {children}
          </MediaUploads>
        ) : (
          children
        )}
      </MediaContext.Provider>
    </PartnerUserContext.Provider>
  );
}

export default function ProtectedLayout({ children }: { children: React.ReactNode }) {
  const { t } = useUiTranslation();
  const { data: session, isPending } = useLoginSession();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryString = searchParams.toString();
  const callbackURL = queryString ? `${pathname}?${queryString}` : pathname;

  // Show loading state while checking auth
  if (isPending) {
    const returningFrom = connectionReturnPlatform(pathname, searchParams);
    if (returningFrom) return <ConnectionReturn platform={returningFrom} stage="connecting" />;
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-muted-foreground">{t("loading")}</div>
      </div>
    );
  }

  // Show login form if not authenticated
  if (!session) {
    return <LoginForm callbackURL={callbackURL} />;
  }

  // Render protected content only after subscription status is known.
  return (
    <InviteRedemptionGate userId={session.user.id}>
      <ConfirmProvider>
        {/* Outside the subscription gate: milestones still relay after a trial ends. */}
        <SavedUiPreferenceSync userId={session.user.id} />
        <TimeZoneSync />
        <ActivationAnalytics />
        <WebMcpProvider key={session.user.id}>
          <ScheduleCalendarProvider>
            <PartnerAccess userId={session.user.id} avatar={session.user.image}>
              <SubscriptionGate>
                <SectionLinkComponent.Provider value={Link}>{children}</SectionLinkComponent.Provider>
              </SubscriptionGate>
            </PartnerAccess>
          </ScheduleCalendarProvider>
        </WebMcpProvider>
      </ConfirmProvider>
    </InviteRedemptionGate>
  );
}
