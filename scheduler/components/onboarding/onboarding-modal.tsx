"use client";

import { useEffect, useRef, useState } from "react";

import Link from "next/link";

import { ArrowLeft, ArrowRight, X } from "lucide-react";

import { AssistantSelector } from "@/components/assistant-selector";
import { focusOnboardingTitle, OnboardingDialog, OnboardingGuide } from "@/components/onboarding/onboarding-guide";
import { SignupSourceQuestion } from "@/components/onboarding/signup-source-question";
import { useOnboardingDismissal, useOnboardingState } from "@/components/onboarding/use-onboarding";
import { useStoredOnboardingDismissal } from "@/components/onboarding/use-stored-onboarding-dismissal";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useBillingStatus } from "@/hooks/use-billing";
import { useSession } from "@/lib/auth/auth-client";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { setupReminderDueAt } from "@/lib/onboarding/setup-reminder";
import { getOnboardingTrialDays } from "@/lib/onboarding/trial-days";

export function OnboardingModal() {
  const { copy } = useUiCopy();
  const { t } = useUiTranslation();
  const { data: session } = useSession();
  const { data: billing } = useBillingStatus();
  const { dismissed, dismiss, ready } = useOnboardingDismissal();
  const enabled = billing?.active === true && ready && !dismissed;
  const user = session?.user;
  const reminder = useStoredOnboardingDismissal(user ? `simplepost:onboarding:connect-reminder:v1:${user.id}` : null);
  const { dismissed: assistantSkipped, dismiss: skipAssistant } = useStoredOnboardingDismissal(
    user ? `simplepost:onboarding:assistant-skipped:v1:${user.id}` : null,
  );
  const manualLink = useRef<HTMLAnchorElement>(null);
  const [openedAt] = useState(Date.now);
  const isAtLeastTwoDaysOld = Boolean(user && setupReminderDueAt(new Date(user.createdAt)).getTime() <= openedAt);
  const checkReminder = billing?.active === true && isAtLeastTwoDaysOld && reminder.ready;
  const [assistantView, setAssistantView] = useState<"setup" | "chooser" | "checking">("setup");
  const { data: state, isFetchedAfterMount } = useOnboardingState(
    enabled || (checkReminder && !reminder.dismissed),
    assistantView !== "setup",
  );

  useEffect(() => {
    if (enabled && isFetchedAfterMount && state?.hasPost) dismiss();
  }, [enabled, isFetchedAfterMount, state?.hasPost, dismiss]);

  useEffect(() => {
    if (state?.hasAiConnection) setAssistantView("setup");
  }, [state?.hasAiConnection]);

  if (checkReminder && isFetchedAfterMount && state && !state.hasConnectedAccount && !state.hasPublishedPost) {
    if (reminder.dismissed) return null;
    return (
      <aside className="mb-6 flex items-start gap-3 rounded-lg border border-border bg-card p-4">
        <div className="min-w-0 flex-1">
          <p className="mb-3 text-sm text-foreground">
            {copy("Connect a social account to schedule your first post.")}
          </p>
          <Button asChild size="sm">
            <Link href="/accounts?onboarding=connect">{copy("Connect an account")}</Link>
          </Button>
        </div>
        <Button type="button" size="icon" variant="ghost" onClick={reminder.dismiss} aria-label={copy("Close")}>
          <X aria-hidden="true" />
        </Button>
      </aside>
    );
  }

  if (!enabled || !isFetchedAfterMount || !state || state.hasPost) return null;

  if (assistantView === "chooser" && !state.hasAiConnection) {
    return (
      <OnboardingDialog onClose={() => setAssistantView("setup")}>
        <div className="flex min-h-0 flex-col gap-4 p-6 sm:p-8">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setAssistantView("setup")}
            className="-ms-2 self-start text-muted-foreground">
            <ArrowLeft aria-hidden="true" className="rtl:rotate-180" />
            {copy("Back to setup")}
          </Button>
          <DialogHeader className="text-start">
            <DialogTitle ref={focusOnboardingTitle} tabIndex={-1} className="outline-none">
              {copy("Connect your AI assistant")}
            </DialogTitle>
            <DialogDescription>
              {copy("Choose your assistant and sign in with the same SimplePost account.")}
            </DialogDescription>
          </DialogHeader>
          <AssistantSelector onInstall={() => setAssistantView("checking")} />
        </div>
      </OnboardingDialog>
    );
  }

  return (
    <OnboardingDialog onClose={dismiss}>
      <OnboardingGuide
        trialDays={getOnboardingTrialDays(billing)}
        hasConnectedAccount={state.hasConnectedAccount}
        hasAiConnection={state.hasAiConnection}
        assistantSkipped={assistantSkipped}
        onSkip={dismiss}
        question={<SignupSourceQuestion />}
        connectAccount={
          <Button asChild size="sm">
            <Link href="/accounts?onboarding=connect">
              {copy("Connect an account")}
              <ArrowRight aria-hidden="true" className="rtl:rotate-180" />
            </Link>
          </Button>
        }
        connectAssistant={
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => setAssistantView("chooser")}>
              {copy("Connect an assistant (optional)")}
              <ArrowRight aria-hidden="true" className="rtl:rotate-180" />
            </Button>
            {!assistantSkipped && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  skipAssistant();
                  setAssistantView("setup");
                  manualLink.current?.focus();
                }}>
                {t("maybeLater")}
              </Button>
            )}
            {assistantView === "checking" && (
              <p role="status" className="basis-full text-xs text-muted-foreground">
                {copy("Checking for your assistant connection…")}
              </p>
            )}
          </>
        }
        writeManually={
          <Button asChild size="sm" variant="default">
            <Link href="/schedule" ref={manualLink}>
              {copy("Write your first post")}
            </Link>
          </Button>
        }
      />
    </OnboardingDialog>
  );
}
