"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Plus } from "lucide-react";
import { toast } from "sonner";

import { AccountAvatar } from "@/components/account-avatar";
import { AssistantConnectionHandoff } from "@/components/accounts/assistant-connection-handoff";
import { ConnectionReturn, connectionReturnPlatform } from "@/components/accounts/connection-return";
import { InstagramReconnectDialog } from "@/components/accounts/instagram-reconnect-dialog";
import { NativePostTracking } from "@/components/accounts/native-post-tracking";
import { FeedbackPromptHost } from "@/components/feedback/feedback-prompt-host";
import { HelpLink } from "@/components/help-link";
import { MetaAccess } from "@/components/meta-engagement";
import { Navbar } from "@/components/navbar";
import { PlatformIconBadge } from "@/components/platform-icons";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AccountCardActions, AccountCardView } from "@/components/visual/account-card";
import { AccountPlatformChoices } from "@/components/visual/account-platform-picker";
import { AccountsSection, ConnectingAccountDialog } from "@/components/visual/accounts-section";
import { accountTitle, normalizePlatformId } from "@/components/visual/platforms";
import { useWorkspaceIndex, workspaceHref } from "@/components/workspaces/switcher";
import { useAccounts } from "@/hooks/use-accounts";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { useConnectForem, useDisconnectAccount, useConnectTelegram } from "@/hooks/use-mutations";
import { PILOT_CONNECTION_FEATURES, recoveryReturnPath, resumeRecoveryHref } from "@/lib/accounts/reconnect-navigation";
import { useSession } from "@/lib/auth/auth-client";
import { SOCIAL_PLATFORMS, getPlatformById, getAccountDisplayName } from "@/lib/config";
import { useUiTranslation } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { logClientError } from "@/lib/logger/client";
import { oauthErrorKey } from "@/lib/oauth/error-messages";
import { consumePreviewSetup, previewOwner, previewReturn } from "@/lib/preview/recovery";
import { queryKeys } from "@/lib/query-client";
import type { ConnectedAccount } from "@/types";

const CONNECTION_RETURN_KEY = "simplepost:account-connection:return";
/** The platform of the last connection attempt, so a failure prompt can name it. */
const CONNECTION_PLATFORM_KEY = "simplepost:account-connection:platform";
const WORKSPACE_RETURN_PATH = "/accounts?source=workspace";

function clearConnectionReturn() {
  try {
    window.sessionStorage.removeItem(CONNECTION_RETURN_KEY);
  } catch {
    // Storage can be unavailable.
  }
}

function TelegramHelpLink({
  message,
  name,
}: {
  message: "botTokenHelp" | "chatIdHelp";
  name: "botfather" | "userinfobot";
}) {
  const { t } = useUiTranslation();
  const marker = "\uE000";
  const [before, after] = t(message, { link: marker }).split(marker);
  return (
    <>
      {before}
      <a
        href={`https://t.me/${name}`}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2 hover:text-foreground">
        <bdi dir="ltr">{name === "botfather" ? "@BotFather" : "@userinfobot"}</bdi>
      </a>
      {after}
    </>
  );
}

export default function AccountsPage() {
  const { copy } = useUiCopy();
  const { id, requested, enabled, current, pending, data } = useWorkspaceIndex();
  if (requested && (pending || (enabled && !current))) {
    return (
      <>
        <Navbar />
        <main className="mx-auto max-w-6xl p-6">
          <p role="status">{pending ? copy("Loading workspace…") : copy("Workspace unavailable.")}</p>
        </main>
      </>
    );
  }
  return (
    <ScopedAccountsPage
      key={id ?? "personal"}
      workspaceId={id}
      workspaceName={
        current?.name ??
        (data?.personal.name && data.personal.name !== "Personal Workspace"
          ? data.personal.name
          : copy("Personal Workspace"))
      }
      canManage={!id || current?.role === "Admin"}
      canDisconnect={!id || !!current?.canManage}
    />
  );
}
function ScopedAccountsPage({
  workspaceName,
  workspaceId,
  canManage,
  canDisconnect,
}: {
  workspaceId: string | null;
  workspaceName: string;
  canManage: boolean;
  canDisconnect: boolean;
}) {
  const { copy } = useUiCopy();
  const { locale, t } = useUiTranslation();
  const readOnly = (useWorkspaceReadOnly() && !workspaceId) || !canManage;
  const { hasFeature, isPending: featuresPending } = useFeatures();
  const instagramFacebookEnabled = hasFeature("INSTAGRAM_FACEBOOK_LOGIN");
  const pilotConnection = Boolean(workspaceId) || PILOT_CONNECTION_FEATURES.some((feature) => hasFeature(feature));
  const router = useRouter();
  const searchParams = useSearchParams();
  const accountsHref = workspaceHref("/accounts", workspaceId);
  const fromLegacyWorkspace = !pilotConnection && searchParams.get("source") === "workspace";
  const connectionReturn = fromLegacyWorkspace ? WORKSPACE_RETURN_PATH : accountsHref;
  const queryClient = useQueryClient();
  const handledConnection = useRef(false);
  const onboardingConnection = useRef(false);
  const { data: session } = useSession();
  const previewPath = previewReturn(searchParams.get("returnTo"), workspaceId);
  const [previewSetup, setPreviewSetup] = useState<string | null>(null);
  const cancelPreview = () => {
    if (!previewSetup) return;
    clearConnectionReturn();
    router.replace(previewSetup + "&connection=cancelled");
  };
  const handledReconnect = useRef(false);
  const [manualHandoff, setManualHandoff] = useState<{ platform: string; token: string } | null>(null);
  const [connectionError, setConnectionError] = useState<MessageKey | null>(null);
  const [connectionDone, setConnectionDone] = useState<{ platform: string; href: string } | null>(null);
  const [recoveryReturnTo, setRecoveryReturnTo] = useState<string | null>(null);
  const [failedPlatform, setFailedPlatform] = useState<string | null>(null);
  const { data: accounts = [], isLoading: loading, isError, refetch } = useAccounts(workspaceId);
  const disconnectAccountMutation = useDisconnectAccount(workspaceId);
  const connectTelegramMutation = useConnectTelegram(workspaceId);
  const connectForemMutation = useConnectForem(workspaceId);

  const [connectStep, setConnectStep] = useState<"platform" | "instagram" | null>(null);
  const directInstagramButton = useRef<HTMLButtonElement>(null);
  const [connectingPlatform, setConnectingPlatform] = useState<{
    platform: string;
    accountId?: string;
    pilot: boolean;
    instagramViaFacebook?: boolean;
  } | null>(null);
  const [showDisconnectDialog, setShowDisconnectDialog] = useState(false);
  const [accountToDisconnect, setAccountToDisconnect] = useState<ConnectedAccount | null>(null);
  const [showTelegramDialog, setShowTelegramDialog] = useState(false);
  const [telegramBotToken, setTelegramBotToken] = useState("");
  const [telegramChatId, setTelegramChatId] = useState("");
  const [telegramChannelName, setTelegramChannelName] = useState("");
  const [telegramError, setTelegramError] = useState<MessageKey | "">("");
  const [showForemDialog, setShowForemDialog] = useState(false);
  const [foremInstance, setForemInstance] = useState("https://dev.to");
  const [foremApiKey, setForemApiKey] = useState("");
  const [foremError, setForemError] = useState<MessageKey | "">("");

  // OAuth and manual connections share a quiet hand-off to the dashboard.
  useEffect(() => {
    if (searchParams.get("success") !== "true") {
      handledConnection.current = false;
      return;
    }
    if (handledConnection.current) return;
    handledConnection.current = true;
    const network = connectionReturnPlatform("/accounts", searchParams);
    const confirmConnection = () =>
      refetch().then(({ data, isError }) => {
        if (isError) {
          toast.error(copy("Failed to fetch accounts"));
          return;
        }
        const matches = data?.filter((account) => account.platform === network) ?? [];
        const names = matches.map((a) => a.username || getAccountDisplayName(a));
        toast.success(
          [
            t("accountConnected"),
            workspaceName,
            network && getPlatformById(network)?.name,
            ...(names.length === 1 ? names : []),
          ]
            .filter(Boolean)
            .join(" · "),
        );
      });
    void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
    void queryClient.invalidateQueries({ queryKey: queryKeys.onboarding });
    void queryClient.invalidateQueries({ queryKey: queryKeys.analytics });
    void queryClient.invalidateQueries({ queryKey: ["social-inbox"] });
    void queryClient.invalidateQueries({ queryKey: ["team-workspace"] });
    let destination = connectionReturn;
    try {
      destination = recoveryReturnPath(window.sessionStorage.getItem(CONNECTION_RETURN_KEY)) ?? destination;
      window.sessionStorage.removeItem(CONNECTION_RETURN_KEY);
    } catch {
      // Storage can be unavailable; connection success must still be usable.
    }
    const back = previewReturn(destination, workspaceId);
    if (back) destination = back + "&connection=returned";
    if (searchParams.get("source") === "assistant_handoff") {
      void confirmConnection();
      return;
    }
    // Confirm a first connection, then let the user choose the composer or the setup guide on the dashboard.
    const returnedFrom = connectionReturnPlatform("/accounts", searchParams);
    if (destination === "/" && returnedFrom) {
      setConnectionDone({ platform: returnedFrom, href: resumeRecoveryHref(destination) });
      return;
    }

    void confirmConnection();
    router.replace(
      destination === WORKSPACE_RETURN_PATH ? `${destination}&connected=true` : resumeRecoveryHref(destination),
      { scroll: false },
    );
  }, [connectionReturn, queryClient, router, searchParams, t, workspaceId, workspaceName, refetch, copy]);

  useEffect(() => {
    if (!searchParams.get("error")) return;
    setConnectionError(oauthErrorKey(searchParams.get("error")) ?? "accountConnectInterrupted");
    try {
      const path = recoveryReturnPath(window.sessionStorage.getItem(CONNECTION_RETURN_KEY));
      const back = previewReturn(path, workspaceId);
      if (back) {
        clearConnectionReturn();
        // Keep the failure reason. PreviewImport renders only known OAuth messages.
        const reason = new URLSearchParams({ connectionError: searchParams.get("error") ?? "" });
        router.replace(`${back}&connection=cancelled&${reason}`);
        return;
      }
      setRecoveryReturnTo(path);
      setFailedPlatform(window.sessionStorage.getItem(CONNECTION_PLATFORM_KEY));
    } catch {
      /* The account list remains usable without storage. */
    }
  }, [router, searchParams, workspaceId]);

  // Display platform choices on Accounts when coming from the checklist or an assistant.
  useEffect(() => {
    if (
      readOnly ||
      searchParams.has("handoffToken") ||
      searchParams.get("onboarding") !== "connect" ||
      searchParams.get("success") === "true"
    )
      return;
    if (previewPath) return;
    onboardingConnection.current = true;
    setConnectStep("platform");
    router.replace(connectionReturn, { scroll: false });
  }, [connectionReturn, previewPath, readOnly, router, searchParams]);

  useEffect(() => {
    if (connectStep === "instagram") directInstagramButton.current?.focus();
  }, [connectStep]);

  useEffect(() => {
    function restorePicker(event: PageTransitionEvent) {
      if (!event.persisted) return;
      setConnectingPlatform(null);
      if (previewSetup && connectingPlatform) {
        clearConnectionReturn();
        router.replace(previewSetup + "&connection=cancelled");
      }
    }
    window.addEventListener("pageshow", restorePicker);
    return () => window.removeEventListener("pageshow", restorePicker);
  }, [connectingPlatform, previewSetup, router]);

  useEffect(() => {
    if (!connectingPlatform) return;
    // Give the dialog one frame to paint before leaving the page.
    let navigationFrame: number | undefined;
    const paintFrame = requestAnimationFrame(() => {
      navigationFrame = requestAnimationFrame(() => {
        const path = `/api/connect/${connectingPlatform.platform}`;
        const url = new URL(connectingPlatform.pilot ? workspaceHref(path, workspaceId) : path, window.location.origin);
        if (connectingPlatform.instagramViaFacebook) url.searchParams.set("method", "facebook");
        if (connectingPlatform.accountId) {
          url.searchParams.set("reconnectAccountId", connectingPlatform.accountId);
        }
        window.location.assign(url.href);
      });
    });
    return () => {
      cancelAnimationFrame(paintFrame);
      if (navigationFrame !== undefined) cancelAnimationFrame(navigationFrame);
    };
  }, [connectingPlatform, workspaceId]);

  const handleConnect = useCallback(
    (platform: string, returnTo?: string, accountId?: string, instagramViaFacebook?: boolean) => {
      if (readOnly || connectingPlatform) return;
      if (pilotConnection && platform === "twitter") platform = "x";
      setManualHandoff(null);
      const platformConfig = getPlatformById(platform);
      // Preserve the return destination through the provider's full-page OAuth navigation.
      // Reconnects and additional accounts stay on Accounts so their status is visible.
      try {
        window.sessionStorage.setItem(CONNECTION_PLATFORM_KEY, platform);
        window.sessionStorage.setItem(
          CONNECTION_RETURN_KEY,
          recoveryReturnPath(returnTo) ??
            recoveryReturnTo ??
            (workspaceId || fromLegacyWorkspace
              ? connectionReturn
              : onboardingConnection.current || (!loading && accounts.length === 0)
                ? "/"
                : connectionReturn),
        );
      } catch {
        const back = previewReturn(returnTo, workspaceId);
        if (back) {
          router.replace(back + "&connection=cancelled");
          return;
        }
        // Unrelated connections can continue without recovery.
      }

      if (platformConfig?.connectionType === "manual") {
        if (platform === "forem") {
          setShowForemDialog(true);
          setForemError("");
        } else {
          setShowTelegramDialog(true);
          setTelegramError("");
        }
      } else {
        setConnectingPlatform({ platform, accountId, pilot: pilotConnection, instagramViaFacebook });
      }
    },
    [
      readOnly,
      connectingPlatform,
      pilotConnection,
      loading,
      accounts.length,
      recoveryReturnTo,
      router,
      workspaceId,
      fromLegacyWorkspace,
      connectionReturn,
    ],
  );

  useEffect(() => {
    if (
      !previewPath ||
      !session?.user.id ||
      searchParams.get("onboarding") !== "connect" ||
      onboardingConnection.current ||
      searchParams.has("handoffToken") ||
      loading ||
      featuresPending ||
      readOnly
    )
      return;
    onboardingConnection.current = true;
    const platform = searchParams.get("platform");
    if (
      !platform ||
      !consumePreviewSetup(previewPath, platform, previewOwner(session.user.id, workspaceId)) ||
      !SOCIAL_PLATFORMS.some((item) => item.id === platform) ||
      accounts.some((account) => normalizePlatformId(account.platform) === platform && !account.previewOnly)
    ) {
      router.replace(previewPath);
      return;
    }
    setPreviewSetup(previewPath);
    setRecoveryReturnTo(previewPath);
    if (platform === "instagram" && instagramFacebookEnabled) setConnectStep("instagram");
    else handleConnect(platform, previewPath);
  }, [
    previewPath,
    workspaceId,
    session?.user.id,
    searchParams,
    loading,
    featuresPending,
    readOnly,
    accounts,
    router,
    handleConnect,
    instagramFacebookEnabled,
  ]);

  useEffect(() => {
    const accountId = searchParams.get("reconnect");
    if (readOnly || loading || featuresPending || !accountId || handledReconnect.current) return;
    const account = accounts.find((entry) => entry.id === accountId);
    handledReconnect.current = true;
    if (account)
      handleConnect(
        account.platform,
        recoveryReturnPath(searchParams.get("returnTo")) ?? accountsHref,
        pilotConnection ? account.id : undefined,
      );
    else {
      setConnectionError("accountDisconnectedSaved");
      setRecoveryReturnTo(recoveryReturnPath(searchParams.get("returnTo")));
    }
  }, [accounts, accountsHref, featuresPending, handleConnect, loading, pilotConnection, readOnly, searchParams]);
  const openManualHandoff = useCallback((platform: string, token: string) => {
    setManualHandoff({ platform, token });
    if (platform === "forem") setShowForemDialog(true);
    else if (platform === "telegram") setShowTelegramDialog(true);
  }, []);
  const manualSuccessUrl = (platform: string) => {
    const params = new URLSearchParams({ success: "true", platform });
    if (manualHandoff?.platform === platform) params.set("source", "assistant_handoff");
    else if (fromLegacyWorkspace) params.set("source", "workspace");
    return workspaceHref(`/accounts?${params}`, workspaceId);
  };
  const closeForemDialog = () => {
    setShowForemDialog(false);
    setForemApiKey("");
    setForemError("");
  };

  const handleForemConnect = async () => {
    if (!foremInstance.trim() || !foremApiKey.trim()) {
      setForemError("foremMissingFields");
      return;
    }
    if (!/^https:\/\//i.test(foremInstance.trim())) {
      setForemError("foremHttpsRequired");
      return;
    }
    setForemError("");
    try {
      await connectForemMutation.mutateAsync({
        instanceUrl: foremInstance.trim(),
        apiKey: foremApiKey.trim(),
        ...(manualHandoff?.platform === "forem" && { handoffToken: manualHandoff.token }),
      });
      closeForemDialog();
      // Reuse the OAuth success hand-off for manual connections.
      router.replace(manualSuccessUrl("forem"), { scroll: false });
    } catch (error) {
      logClientError(error, "Forem connection error");
      setForemError("foremConnectionFailed");
    }
  };

  const handleTelegramConnect = async () => {
    if (!telegramBotToken.trim() || !telegramChatId.trim()) {
      setTelegramError("telegramMissingFields");
      return;
    }

    setTelegramError("");

    try {
      await connectTelegramMutation.mutateAsync({
        ...(manualHandoff?.platform === "telegram" && { handoffToken: manualHandoff.token }),
        botToken: telegramBotToken.trim(),
        chatId: telegramChatId.trim(),
        channelName: telegramChannelName.trim() || undefined,
      });

      setShowTelegramDialog(false);
      setTelegramBotToken("");
      setTelegramChatId("");
      setTelegramChannelName("");
      router.replace(manualSuccessUrl("telegram"), { scroll: false });
    } catch (error) {
      logClientError(error, "Telegram connection error");
      setTelegramError("telegramConnectionFailed");
    }
  };

  const handleDisconnectClick = (account: ConnectedAccount) => {
    setAccountToDisconnect(account);
    setShowDisconnectDialog(true);
  };

  const handleDisconnectConfirm = async () => {
    if (!accountToDisconnect) return;

    try {
      await disconnectAccountMutation.mutateAsync(accountToDisconnect.id);
      setShowDisconnectDialog(false);
      setAccountToDisconnect(null);
    } catch (error) {
      logClientError(error, "Disconnect error", { accountId: accountToDisconnect.id });
      toast.error(t("accountDisconnectFailed"));
    }
  };

  useEffect(() => {
    const requestedAccount = searchParams.get("disconnect");
    if (!requestedAccount || !canDisconnect || readOnly || loading) return;
    const account = accounts.find((item) => item.id === requestedAccount);
    if (account) {
      setAccountToDisconnect(account);
      setShowDisconnectDialog(true);
    }
    router.replace(accountsHref, { scroll: false });
  }, [accounts, accountsHref, canDisconnect, loading, readOnly, router, searchParams]);

  const instagramReconnectId =
    connectionError === "oauthReconnectAccountMismatch" ? searchParams.get("instagramReconnect") : null;
  const instagramReconnectAccount = accounts.find(
    (account) => account.id === instagramReconnectId && account.platform === "instagram",
  );
  function dismissInstagramReconnect() {
    setConnectionError(null);
    setRecoveryReturnTo(null);
    clearConnectionReturn();
    const params = new URLSearchParams(searchParams);
    params.delete("error");
    params.delete("instagramReconnect");
    router.replace(params.size > 0 ? `/accounts?${params}` : "/accounts", { scroll: false });
  }

  if (connectionDone) {
    const connected = accounts
      .filter((account) => normalizePlatformId(account.platform) === connectionDone.platform)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
    return (
      <ConnectionReturn
        platform={connectionDone.platform}
        stage="connected"
        accountLabel={
          connected ? getAccountDisplayName({ ...connected, platform: normalizePlatformId(connected.platform) }) : null
        }
        onWritePost={() => router.replace("/schedule")}
        onContinueSetup={() => router.replace(connectionDone.href, { scroll: false })}
      />
    );
  }

  const connectFailed = connectionError && connectionError !== "accountDisconnectedSaved" ? connectionError : null;
  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-6">
        {!workspaceId && (
          <FeedbackPromptHost
            key={connectFailed ? connectionError : "accounts"}
            keys={connectFailed ? ["platform_connect_failed"] : ["platforms_first_visit"]}
            errorCode={connectFailed ?? undefined}
            platform={connectFailed ? (failedPlatform ?? undefined) : undefined}
            paused={loading || Boolean(connectingPlatform)}
          />
        )}
        {previewPath && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              clearConnectionReturn();
              router.replace(previewPath + "&connection=cancelled");
            }}>
            {copy("Continue to the composer")}
          </Button>
        )}
        {connectionError && !instagramReconnectId && (
          <Alert variant="destructive" className="mb-4" role="alert">
            <AlertDescription className="space-y-3">
              <p>
                {pilotConnection && searchParams.get("scopeUnavailable") === "tiktok"
                  ? copy(
                      "TikTok rejected a requested permission. TikTok must approve it before this account can grant access.",
                    )
                  : connectionError === "oauthDenied" && failedPlatform
                    ? copy(
                        "{{platform}} wasn't connected because access wasn't granted. Connect again and approve the request.",
                        { platform: getPlatformById(failedPlatform)?.name ?? failedPlatform },
                      )
                    : t(connectionError)}
              </p>
              {searchParams.get("source") === "assistant_handoff" && <p>{t("returnFreshLink")}</p>}
              {recoveryReturnTo && recoveryReturnTo !== "/accounts" && (
                <Button asChild size="sm" variant="outline">
                  <Link href={resumeRecoveryHref(recoveryReturnTo)} onClick={clearConnectionReturn}>
                    {recoveryReturnTo === "/"
                      ? t("backDashboard")
                      : recoveryReturnTo === WORKSPACE_RETURN_PATH ||
                          (pilotConnection && recoveryReturnTo.startsWith("/accounts"))
                        ? t("backToAccounts")
                        : pilotConnection
                          ? copy("Go back")
                          : t("backToPost")}
                  </Link>
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        {searchParams.get("instagramFacebook") === "noLinkedAccount" && (
          <Alert variant="destructive" className="mb-6">
            <AlertDescription>
              {copy(
                "No eligible Instagram account was found. Link it to a Facebook Page you can publish to, or connect directly with Instagram.",
              )}
            </AlertDescription>
          </Alert>
        )}
        {searchParams.get("instagramFacebook") === "permissions" && (
          <Alert variant="destructive" className="mb-6">
            <AlertDescription>
              {copy(
                "Facebook did not grant the required Instagram publishing permissions. Connect again and allow the requested access.",
              )}
            </AlertDescription>
          </Alert>
        )}
        {!workspaceId && !readOnly && <AssistantConnectionHandoff onManual={openManualHandoff} />}
        {fromLegacyWorkspace && searchParams.get("connected") === "true" && (
          <Alert className="mb-6 border-primary/25 bg-primary/5">
            <AlertDescription>{t("handoffComplete")}</AlertDescription>
          </Alert>
        )}
        <Dialog
          open={connectStep !== null}
          onOpenChange={(open) => {
            setConnectStep(open ? "platform" : null);
            if (!open) cancelPreview();
          }}>
          <div className="mb-4 space-y-1 text-sm">
            <strong>
              <bdi>{workspaceName}</bdi>
              {!loading && !isError && (
                <>
                  {" · "}
                  {copy("{{count, number}} connected accounts", { count: accounts.length })}
                </>
              )}
            </strong>
            <p className="text-muted-foreground">{copy("Each workspace has its own connected accounts.")}</p>
          </div>
          <AccountsSection
            platforms={SOCIAL_PLATFORMS}
            showPicker={false}
            onConnect={handleConnect}
            action={
              !readOnly && (
                <DialogTrigger asChild>
                  <Button size="sm" className="gap-2">
                    <Plus className="size-4" />
                    {t("connectAccount")}
                  </Button>
                </DialogTrigger>
              )
            }
            emptyAction={
              !readOnly && (
                <Button onClick={() => setConnectStep("platform")}>
                  <Plus className="size-4" />
                  {t("connectFirstAccount")}
                </Button>
              )
            }
            loading={loading}
            failed={isError}
            onRetry={() => void refetch()}
            empty={accounts.length === 0}>
            {accounts.map((account: ConnectedAccount) => {
              const platformConfig = getPlatformById(account.platform);
              if (!platformConfig) return null;
              const canSwitchToFacebook =
                instagramFacebookEnabled && account.platform === "instagram" && !account.instagramViaFacebook;
              const accountActions = (
                <AccountCardActions
                  reconnect={() =>
                    pilotConnection || account.instagramViaFacebook
                      ? handleConnect(account.platform, accountsHref, account.id)
                      : handleConnect(account.platform)
                  }
                  disconnect={canDisconnect ? () => handleDisconnectClick(account) : undefined}
                />
              );
              return (
                <AccountCardView
                  key={account.id}
                  avatar={
                    <AccountAvatar
                      accountId={account.id}
                      avatarVersion={account.updatedAt}
                      profilePicture={account.profilePicture}
                      platform={platformConfig.id}
                      size="lg"
                    />
                  }
                  name={accountTitle(account)}
                  platform={account.platform}
                  connectedAt={new Date(account.createdAt).toLocaleDateString(locale)}
                  email={account.email}
                  credentialStatus={account.credentialStatus}
                  actions={
                    !readOnly &&
                    (canSwitchToFacebook ? (
                      <div className="flex flex-col items-start gap-1 sm:items-end">
                        <div className="flex gap-2">{accountActions}</div>
                        <Button
                          type="button"
                          variant="link"
                          className="h-auto min-h-7 rounded-sm px-0 py-1 text-xs font-normal text-muted-foreground hover:text-foreground"
                          disabled={Boolean(connectingPlatform)}
                          onClick={() => handleConnect("instagram", accountsHref, account.id, true)}>
                          {copy("Switch to Facebook Login")}
                        </Button>
                      </div>
                    ) : (
                      accountActions
                    ))
                  }>
                  {canDisconnect &&
                    !account.previewOnly &&
                    ["instagram", "facebook", "threads"].includes(account.platform) && (
                      <MetaAccess
                        key={account.updatedAt.toString()}
                        scope={{ accountId: account.id, workspaceId: workspaceId ?? undefined }}
                        platform={account.platform}
                        viaPage={account.instagramViaFacebook}
                        permissions={account.scope}
                        canCheck={!readOnly && !!account.outboundMentionsEnabled}
                      />
                    )}
                  {account.nativeTrackingPolicy && (
                    <NativePostTracking
                      account={account}
                      workspaceId={workspaceId}
                      canManage={canDisconnect && !readOnly}
                    />
                  )}
                </AccountCardView>
              );
            })}
          </AccountsSection>
          <DialogContent
            className={
              connectStep === "instagram"
                ? "max-h-[calc(100dvh-2rem)] overflow-y-auto"
                : "max-w-2xl max-h-[85vh] overflow-y-auto"
            }
            style={
              connectStep === "instagram"
                ? { maxWidth: "min(calc(100% - 2rem), 42rem)", transitionProperty: "none" }
                : undefined
            }>
            {connectStep === "instagram" ? (
              <>
                <DialogHeader className="pe-5 text-start">
                  <DialogTitle>{copy("Connect Instagram")}</DialogTitle>
                  <DialogDescription>
                    {copy("Choose how to connect your Instagram professional account.")}
                  </DialogDescription>
                </DialogHeader>
                <div className="grid gap-3 sm:grid-cols-2">
                  {[
                    {
                      platform: "instagram",
                      title: copy("Connect with Instagram"),
                      description: copy("Use your Instagram login, with or without a Facebook Page."),
                    },
                    {
                      platform: "facebook",
                      title: copy("Connect through Facebook"),
                      description: copy(
                        "Use a linked Facebook Page to add the Paid Partnership label to Instagram posts.",
                      ),
                    },
                  ].map(({ platform, title, description }) => (
                    <button
                      key={platform}
                      type="button"
                      ref={platform === "instagram" ? directInstagramButton : undefined}
                      aria-labelledby={`instagram-login-${platform}-title`}
                      aria-describedby={`instagram-login-${platform}-description`}
                      className="group flex cursor-pointer flex-col gap-3 rounded-xl border border-border bg-background p-4 text-start transition-colors hover:border-primary/50 hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
                      onClick={() => {
                        setConnectStep(null);
                        handleConnect("instagram", undefined, undefined, platform === "facebook");
                      }}>
                      <span className="flex w-full items-center justify-between gap-3" aria-hidden="true">
                        <span className="flex items-center">
                          <PlatformIconBadge
                            platform="instagram"
                            className="size-10 border-0"
                            iconClassName="text-xl"
                          />
                          {platform === "facebook" && (
                            <PlatformIconBadge
                              platform="facebook"
                              className="-ms-1.5 size-10 border-0 ring-2 ring-background"
                              iconClassName="text-xl"
                            />
                          )}
                        </span>
                        <ArrowRight className="size-4 text-muted-foreground group-hover:text-foreground rtl:rotate-180" />
                      </span>
                      <span className="space-y-1">
                        <span id={`instagram-login-${platform}-title`} className="block text-sm font-semibold">
                          {title}
                        </span>
                        <span
                          id={`instagram-login-${platform}-description`}
                          className="block text-sm leading-relaxed text-muted-foreground">
                          {description}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <DialogHeader>
                  <div className="section-kicker">
                    <span className="section-kicker-dot" />
                    <span className="section-kicker-label">{t("connect")}</span>
                  </div>
                  <DialogTitle className="text-xl tracking-tight">{t("newAccount")}</DialogTitle>
                  <DialogDescription>{t("pickPlatformToConnect")}</DialogDescription>
                </DialogHeader>
                <HelpLink path="/accounts#platform-requirements">{t("checkPlatformRequirements")}</HelpLink>
                <span className="sr-only" role="status">
                  {connectingPlatform ? t("connecting") : ""}
                </span>
                <div className="mt-4">
                  <AccountPlatformChoices
                    platforms={SOCIAL_PLATFORMS}
                    connectingPlatform={connectingPlatform?.platform}
                    onSelect={(platform) => {
                      if (platform === "instagram" && instagramFacebookEnabled) {
                        setConnectStep("instagram");
                        return;
                      }
                      setConnectStep(null);
                      handleConnect(platform);
                    }}
                  />
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>
      </main>

      <InstagramReconnectDialog
        open={Boolean(instagramReconnectId && !connectingPlatform)}
        account={instagramReconnectAccount}
        backHref={
          recoveryReturnTo && recoveryReturnTo !== accountsHref ? resumeRecoveryHref(recoveryReturnTo) : undefined
        }
        onBack={clearConnectionReturn}
        onDismiss={dismissInstagramReconnect}
        onRetry={
          instagramReconnectAccount && pilotConnection && !featuresPending && !readOnly
            ? () => handleConnect("instagram", recoveryReturnTo ?? accountsHref, instagramReconnectAccount.id)
            : undefined
        }
      />

      <ConnectingAccountDialog
        platform={connectingPlatform?.platform}
        reconnecting={Boolean(connectingPlatform?.accountId)}
      />

      <Dialog
        open={showForemDialog}
        onOpenChange={(open) => {
          if (open) setShowForemDialog(true);
          else {
            cancelPreview();
            closeForemDialog();
          }
        }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="section-kicker">
              <span className="section-kicker-dot" />
              <span className="section-kicker-label">DEV/Forem</span>
            </div>
            <DialogTitle className="text-xl tracking-tight">
              {t("connectNamedPlatform", { platform: "DEV/Forem" })}
            </DialogTitle>
            <DialogDescription>{t("foremKeyDescription")}</DialogDescription>
            <HelpLink path="/forem">{t("foremSetupGuide")}</HelpLink>
          </DialogHeader>
          <div className="space-y-4 mt-2">
            {foremError && (
              <Alert variant="destructive">
                <AlertDescription>{t(foremError, { prefix: "https://" })}</AlertDescription>
              </Alert>
            )}
            <div>
              <Label
                htmlFor="foremInstance"
                className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                {t("instanceUrl")}
              </Label>
              <Input
                id="foremInstance"
                dir="ltr"
                placeholder="https://dev.to"
                value={foremInstance}
                onChange={(e) => setForemInstance(e.target.value)}
                className="mt-2 font-mono text-xs"
              />
              <p className="text-xs text-muted-foreground mt-1.5">
                {t("foremInstanceHelp", { url: "https://dev.to" })}
              </p>
            </div>
            <div>
              <Label
                htmlFor="foremApiKey"
                className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                {t("apiKey")}
              </Label>
              <Input
                id="foremApiKey"
                dir="ltr"
                type="password"
                value={foremApiKey}
                onChange={(e) => setForemApiKey(e.target.value)}
                className="mt-2 font-mono text-xs"
              />
              <p className="text-xs text-muted-foreground mt-1.5">
                {t("foremKeyHelp", { path: "Settings → Extensions → DEV Community API Keys" })}
              </p>
            </div>
          </div>
          <div className="flex gap-3 mt-2">
            <Button
              variant="outline"
              onClick={() => {
                cancelPreview();
                closeForemDialog();
              }}
              disabled={connectForemMutation.isPending}
              className="flex-1">
              {t("cancel")}
            </Button>
            <Button onClick={handleForemConnect} disabled={connectForemMutation.isPending} className="flex-1">
              <span>{connectForemMutation.isPending ? t("connecting") : t("connect")}</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Disconnect Confirmation Dialog */}
      <Dialog open={showDisconnectDialog} onOpenChange={setShowDisconnectDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-xl tracking-tight">{t("disconnectAccount")}</DialogTitle>
            <DialogDescription>
              {copy(
                "Published posts stay in your history. Disconnecting removes access to analytics and Inbox for this account.",
              )}{" "}
              {copy("Scheduled posts may fail if you disconnect this account. Published posts stay live.")}
            </DialogDescription>
          </DialogHeader>
          {accountToDisconnect && (
            <div className="py-2">
              <div className="flex items-center gap-3 p-3 bg-secondary border border-border rounded-lg">
                {(() => {
                  const platformConfig = getPlatformById(accountToDisconnect.platform);
                  return platformConfig ? (
                    <>
                      <AccountAvatar
                        accountId={accountToDisconnect.id}
                        avatarVersion={accountToDisconnect.updatedAt}
                        profilePicture={accountToDisconnect.profilePicture}
                        platform={platformConfig.id}
                        size="md"
                      />
                      <div>
                        <p className="font-medium text-sm">{getAccountDisplayName(accountToDisconnect)}</p>
                        <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground mt-0.5">
                          {platformConfig.name}
                        </p>
                      </div>
                    </>
                  ) : null;
                })()}
              </div>
            </div>
          )}
          <div className="flex gap-3">
            <Button
              variant="outline"
              onClick={() => setShowDisconnectDialog(false)}
              disabled={disconnectAccountMutation.isPending}
              className="flex-1">
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={handleDisconnectConfirm}
              disabled={disconnectAccountMutation.isPending}
              className="flex-1">
              <span>{disconnectAccountMutation.isPending ? t("disconnecting") : t("disconnect")}</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Telegram Connection Dialog */}
      <Dialog
        open={showTelegramDialog}
        onOpenChange={(open) => {
          setShowTelegramDialog(open);
          if (!open) cancelPreview();
        }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="section-kicker">
              <span className="section-kicker-dot" />
              <span className="section-kicker-label">Telegram</span>
            </div>
            <DialogTitle className="text-xl tracking-tight">
              {t("connectNamedPlatform", { platform: "Telegram" })}
            </DialogTitle>
            <DialogDescription>
              {t("telegramConnectDescription")}{" "}
              {copy("Add your bot as a channel administrator with permission to post.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 mt-2">
            {telegramError && (
              <Alert variant="destructive">
                <AlertDescription>{t(telegramError)}</AlertDescription>
              </Alert>
            )}
            <div>
              <Label
                htmlFor="botToken"
                className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                {t("botToken")}
              </Label>
              <Input
                id="botToken"
                autoComplete="off"
                required
                dir="ltr"
                type="password"
                placeholder="1234567890:ABCdefGHIjklMNOpqrsTUVwxyz"
                value={telegramBotToken}
                onChange={(e) => setTelegramBotToken(e.target.value)}
                className="mt-2 font-mono text-xs"
              />
              <p className="text-xs text-muted-foreground mt-1.5">
                <TelegramHelpLink message="botTokenHelp" name="botfather" />
              </p>
            </div>
            <div>
              <Label
                htmlFor="chatId"
                className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                {t("chatId")}
              </Label>
              <Input
                id="chatId"
                required
                dir="ltr"
                type="text"
                placeholder="-1001234567890"
                value={telegramChatId}
                onChange={(e) => setTelegramChatId(e.target.value)}
                className="mt-2 font-mono text-xs"
              />
              <p className="text-xs text-muted-foreground mt-1.5">
                <TelegramHelpLink message="chatIdHelp" name="userinfobot" />
              </p>
            </div>
            <div>
              <Label
                htmlFor="channelName"
                className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                {t("channelNameOptional")}
              </Label>
              <Input
                id="channelName"
                type="text"
                placeholder={t("exampleChannelName")}
                dir="auto"
                value={telegramChannelName}
                onChange={(e) => setTelegramChannelName(e.target.value)}
                className="mt-2"
              />
              <p className="text-xs text-muted-foreground mt-1.5">{t("channelNameHelp")}</p>
            </div>
          </div>
          <div className="flex gap-3 mt-2">
            <Button
              variant="outline"
              onClick={() => {
                cancelPreview();
                setShowTelegramDialog(false);
                setTelegramBotToken("");
                setTelegramChatId("");
                setTelegramChannelName("");
                setTelegramError("");
              }}
              disabled={connectTelegramMutation.isPending}
              className="flex-1">
              {t("cancel")}
            </Button>
            <Button
              onClick={handleTelegramConnect}
              disabled={!telegramBotToken.trim() || !telegramChatId.trim() || connectTelegramMutation.isPending}
              className="flex-1">
              <span>{connectTelegramMutation.isPending ? t("connecting") : t("connect")}</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
