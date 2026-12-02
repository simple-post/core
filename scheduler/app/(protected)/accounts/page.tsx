"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";

import { AccountAvatar } from "@/components/account-avatar";
import { AssistantConnectionHandoff } from "@/components/accounts/assistant-connection-handoff";
import { InstagramReconnectDialog } from "@/components/accounts/instagram-reconnect-dialog";
import { NativePostTracking } from "@/components/accounts/native-post-tracking";
import { HelpLink } from "@/components/help-link";
import { Navbar } from "@/components/navbar";
import { PlatformIcon, PlatformIconBadge } from "@/components/platform-icons";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AccountCardView, AccountsHeading, ConnectAccountsEmpty } from "@/components/visual/account-card";
import { useWorkspaceIndex, workspaceHref } from "@/components/workspaces/switcher";
import { useAccounts } from "@/hooks/use-accounts";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { useConnectForem, useDisconnectAccount, useConnectTelegram } from "@/hooks/use-mutations";
import { PILOT_CONNECTION_FEATURES, recoveryReturnPath, resumeRecoveryHref } from "@/lib/accounts/reconnect-navigation";
import { SOCIAL_PLATFORMS, getPlatformById, getAccountDisplayName } from "@/lib/config";
import { platformHelpPath } from "@/lib/docs";
import { useUiTranslation } from "@/lib/i18n/client";
import { platformDescriptionKey } from "@/lib/i18n/platform-copy";
import type { MessageKey } from "@/lib/i18n/translate";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { logClientError } from "@/lib/logger/client";
import { oauthErrorKey } from "@/lib/oauth/error-messages";
import { queryKeys } from "@/lib/query-client";
import { cn } from "@/lib/utils";
import type { ConnectedAccount } from "@/types";

const CONNECTION_RETURN_KEY = "simplepost:account-connection:return";
const WORKSPACE_RETURN_PATH = "/accounts?source=workspace";

function clearConnectionReturn() {
  try {
    window.sessionStorage.removeItem(CONNECTION_RETURN_KEY);
  } catch {
    // Storage can be unavailable.
  }
}

function getCredentialBadge(account: ConnectedAccount): string | null {
  const status = account.credentialStatus;
  if (!status || status.severity === "ok" || status.state === "refreshing_soon") {
    return null;
  }
  if (status.severity === "error") {
    return "border-destructive/20 bg-destructive/10 text-destructive";
  }
  return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";
}

const credentialCopy = {
  unknown: { label: "checkCredentials", message: "credentialsUnknown" },
  refresh_unavailable: { label: "refreshUnavailable", message: "credentialsRefreshUnavailable" },
  reauth_required: { label: "reconnect", message: "credentialsReconnect" },
} as const;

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
  const { id, requested, enabled, current, pending } = useWorkspaceIndex();
  if (requested && (pending || (enabled && !current))) {
    return (
      <>
        <Navbar />
        <main className="mx-auto max-w-6xl p-6">
          <p role="status">{pending ? "Loading workspace…" : "Workspace unavailable."}</p>
        </main>
      </>
    );
  }
  return <ScopedAccountsPage key={id ?? "personal"} workspaceId={id} canManage={!id || current?.canManage === true} />;
}
function ScopedAccountsPage({ workspaceId, canManage }: { workspaceId: string | null; canManage: boolean }) {
  const { copy } = useUiCopy();
  const { locale, t } = useUiTranslation();
  const readOnly = useWorkspaceReadOnly() || !canManage;
  const { hasFeature, isPending: featuresPending } = useFeatures();
  const pilotConnection = Boolean(workspaceId) || PILOT_CONNECTION_FEATURES.some((feature) => hasFeature(feature));
  const router = useRouter();
  const searchParams = useSearchParams();
  const accountsHref = workspaceHref("/accounts", workspaceId);
  const fromLegacyWorkspace = !pilotConnection && searchParams.get("source") === "workspace";
  const connectionReturn = fromLegacyWorkspace ? WORKSPACE_RETURN_PATH : accountsHref;
  const queryClient = useQueryClient();
  const handledConnection = useRef(false);
  const onboardingConnection = useRef(false);
  const handledReconnect = useRef(false);
  const [manualHandoff, setManualHandoff] = useState<{ platform: string; token: string } | null>(null);
  const [connectionError, setConnectionError] = useState<MessageKey | null>(null);
  const [recoveryReturnTo, setRecoveryReturnTo] = useState<string | null>(null);
  const { data: accounts = [], isLoading: loading, isError } = useAccounts(workspaceId);
  const disconnectAccountMutation = useDisconnectAccount(workspaceId);
  const connectTelegramMutation = useConnectTelegram(workspaceId);
  const connectForemMutation = useConnectForem(workspaceId);

  const [showConnectDialog, setShowConnectDialog] = useState(false);
  const [connectingPlatform, setConnectingPlatform] = useState<{
    platform: string;
    accountId?: string;
    pilot: boolean;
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
    toast.success(t("accountConnected"));
    if (searchParams.get("source") === "assistant_handoff") return;
    router.replace(
      destination === WORKSPACE_RETURN_PATH ? `${destination}&connected=true` : resumeRecoveryHref(destination),
      { scroll: false },
    );
  }, [connectionReturn, queryClient, router, searchParams, t]);

  useEffect(() => {
    if (!searchParams.get("error")) return;
    setConnectionError(oauthErrorKey(searchParams.get("error")) ?? "accountConnectInterrupted");
    try {
      setRecoveryReturnTo(recoveryReturnPath(window.sessionStorage.getItem(CONNECTION_RETURN_KEY)));
    } catch {
      /* The account list remains usable without storage. */
    }
  }, [searchParams]);

  // Direct hand-off from the checklist or an assistant: open the platform picker.
  useEffect(() => {
    if (
      readOnly ||
      searchParams.has("handoffToken") ||
      searchParams.get("onboarding") !== "connect" ||
      searchParams.get("success") === "true"
    )
      return;
    onboardingConnection.current = true;
    setShowConnectDialog(true);
    router.replace(connectionReturn, { scroll: false });
  }, [connectionReturn, readOnly, router, searchParams]);

  useEffect(() => {
    function restorePicker(event: PageTransitionEvent) {
      if (event.persisted) setConnectingPlatform(null);
    }
    window.addEventListener("pageshow", restorePicker);
    return () => window.removeEventListener("pageshow", restorePicker);
  }, []);

  useEffect(() => {
    if (!connectingPlatform) return;
    if (!connectingPlatform.pilot) {
      const timer = window.setTimeout(() => window.location.assign(`/api/connect/${connectingPlatform.platform}`), 0);
      return () => window.clearTimeout(timer);
    }
    // Give the dialog one frame to paint before leaving the page.
    let navigationFrame: number | undefined;
    const paintFrame = requestAnimationFrame(() => {
      navigationFrame = requestAnimationFrame(() => {
        const path = workspaceHref(`/api/connect/${connectingPlatform.platform}`, workspaceId);
        const url = new URL(path, window.location.origin);
        if (connectingPlatform.accountId) url.searchParams.set("reconnectAccountId", connectingPlatform.accountId);
        window.location.assign(url.href);
      });
    });
    return () => {
      cancelAnimationFrame(paintFrame);
      if (navigationFrame !== undefined) cancelAnimationFrame(navigationFrame);
    };
  }, [connectingPlatform, workspaceId]);

  const handleConnect = useCallback(
    (platform: string, returnTo?: string, accountId?: string) => {
      if (readOnly || connectingPlatform) return;
      if (pilotConnection && platform === "twitter") platform = "x";
      setManualHandoff(null);
      const platformConfig = getPlatformById(platform);
      // Preserve the return destination through the provider's full-page OAuth navigation.
      // Reconnects and additional accounts stay on Accounts so their status is visible.
      try {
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
        // Do not block account connection when storage is disabled.
      }

      if (platformConfig?.connectionType === "manual") {
        setShowConnectDialog(false);
        if (platform === "forem") {
          setShowForemDialog(true);
          setForemError("");
        } else {
          setShowTelegramDialog(true);
          setTelegramError("");
        }
      } else {
        if (pilotConnection) setShowConnectDialog(false);
        setConnectingPlatform({ platform, accountId, pilot: pilotConnection });
      }
    },
    [
      readOnly,
      connectingPlatform,
      pilotConnection,
      loading,
      accounts.length,
      recoveryReturnTo,
      workspaceId,
      fromLegacyWorkspace,
      connectionReturn,
    ],
  );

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

  const connectingName =
    getPlatformById(connectingPlatform?.platform ?? "")?.name ?? connectingPlatform?.platform ?? "";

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

  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-6">
        {connectionError && !instagramReconnectId && (
          <Alert variant="destructive" className="mb-4" role="alert">
            <AlertDescription className="space-y-3">
              <p>
                {pilotConnection && searchParams.get("scopeUnavailable") === "tiktok"
                  ? copy(
                      "TikTok rejected a requested permission. TikTok must approve it before this account can grant access.",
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
        {!workspaceId && !readOnly && <AssistantConnectionHandoff onManual={openManualHandoff} />}
        {fromLegacyWorkspace && searchParams.get("connected") === "true" && (
          <Alert className="mb-6 border-primary/25 bg-primary/5">
            <AlertDescription>{t("handoffComplete")}</AlertDescription>
          </Alert>
        )}
        <AccountsHeading
          action={
            readOnly ? undefined : (
              <Button onClick={() => setShowConnectDialog(true)} size="sm" className="gap-2">
                <Plus className="h-4 w-4" />
                <span>{t("connectAccount")}</span>
              </Button>
            )
          }
        />
        <HelpLink path="/accounts" className="mb-4">
          {t("connectionRequirements")}
        </HelpLink>
        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="rounded-2xl border border-border bg-card p-5 animate-pulse">
                <div className="flex items-center gap-4">
                  <div className="h-12 w-12 bg-secondary rounded-lg" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 bg-secondary rounded w-1/3" />
                    <div className="h-3 bg-secondary rounded w-1/2" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : isError ? (
          <p role="alert" className="text-sm text-destructive">
            {copy("Failed to fetch accounts")}
          </p>
        ) : accounts.length === 0 ? (
          <ConnectAccountsEmpty
            action={
              readOnly ? undefined : (
                <Button onClick={() => setShowConnectDialog(true)}>
                  <Plus className="h-4 w-4" />
                  {t("connectFirstAccount")}
                </Button>
              )
            }
          />
        ) : (
          <div className="space-y-3 animate-reveal animate-reveal-delay-1">
            {accounts.map((account: ConnectedAccount) => {
              const platformConfig = getPlatformById(account.platform);
              if (!platformConfig) return null;
              const credentialBadge = getCredentialBadge(account);
              const credentialStatus = account.credentialStatus;
              const credentialLabel =
                credentialStatus && Object.hasOwn(credentialCopy, credentialStatus.state)
                  ? credentialCopy[credentialStatus.state as keyof typeof credentialCopy]
                  : undefined;
              const affected = credentialStatus?.affectedQueuedPosts ?? 0;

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
                  name={getAccountDisplayName(account)}
                  platform={platformConfig.name}
                  connectedAt={new Date(account.createdAt).toLocaleDateString(locale)}
                  health={
                    credentialBadge ? (
                      <span
                        className={`inline-flex w-fit shrink-0 items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-[0.08em] ${credentialBadge}`}>
                        {credentialLabel ? t(credentialLabel.label) : null}
                      </span>
                    ) : null
                  }
                  help={
                    <HelpLink path={platformHelpPath(account.platform)} className="mt-2">
                      {t("connectionHelp")}
                    </HelpLink>
                  }
                  details={
                    <>
                      {!account.previewOnly && (
                        <NativePostTracking account={account} workspaceId={workspaceId} canManage={canManage} />
                      )}
                      {account.email && <p className="text-xs text-muted-foreground mt-1 truncate">{account.email}</p>}
                      {credentialBadge && account.credentialStatus && (
                        <p className="text-xs text-muted-foreground mt-1 max-w-xl">
                          {locale === "en"
                            ? account.credentialStatus.message
                            : credentialLabel && t(credentialLabel.message)}
                        </p>
                      )}
                      {account.credentialStatus?.state === "reauth_required" && (
                        <p role="status" className="text-xs text-destructive mt-1 max-w-xl">
                          {affected > 0 ? t("queuedAccountImpact", { count: affected }) : t("reconnectBeforePosting")}{" "}
                          {t("failedPostsReschedule")}
                        </p>
                      )}
                    </>
                  }
                  actions={
                    readOnly ? undefined : (
                      <>
                        {" "}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            pilotConnection
                              ? handleConnect(account.platform, accountsHref, account.id)
                              : handleConnect(account.platform)
                          }
                          aria-label={t("reconnect")}
                          className="gap-1.5">
                          <RefreshCw className="h-3 w-3" />
                          <span className="hidden sm:inline">{t("reconnect")}</span>
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleDisconnectClick(account)}
                          aria-label={t("disconnect")}
                          className="gap-1.5 text-destructive hover:text-destructive hover:border-destructive/40">
                          <X className="h-3 w-3" />
                          <span className="hidden sm:inline">{t("disconnect")}</span>
                        </Button>
                      </>
                    )
                  }
                />
              );
            })}
          </div>
        )}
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

      <Dialog open={connectingPlatform?.pilot === true}>
        <DialogContent
          className="p-5 sm:max-w-sm"
          showCloseButton={false}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}>
          <div className="flex items-center gap-4">
            <div className="relative flex size-12 shrink-0 items-center justify-center" aria-hidden>
              <span className="absolute inset-0 rounded-full border-2 border-primary/20 border-t-primary motion-safe:animate-spin" />
              <PlatformIconBadge
                platform={connectingPlatform?.platform ?? ""}
                className="size-9 border-0"
                iconClassName="text-base"
              />
            </div>
            <DialogHeader className="min-w-0 gap-1 text-start">
              <DialogTitle>
                {connectingPlatform?.accountId
                  ? copy("Reconnect {{platform}}", { platform: connectingName })
                  : copy("Opening {{platform}}", { platform: connectingName })}
              </DialogTitle>
              <DialogDescription>
                {copy("Finish on {{platform}} to return to SimplePost.", { platform: connectingName })}
              </DialogDescription>
            </DialogHeader>
          </div>
        </DialogContent>
      </Dialog>
      {/* Platform Selector Dialog */}
      <Dialog open={showConnectDialog} onOpenChange={setShowConnectDialog}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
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
          <div className="grid gap-2 sm:grid-cols-2 mt-4">
            {SOCIAL_PLATFORMS.map((platform) => {
              const description = platformDescriptionKey(platform.id);
              const connecting = connectingPlatform?.platform === platform.id;
              return (
                <button
                  key={platform.id}
                  type="button"
                  disabled={connectingPlatform !== null}
                  onClick={() => handleConnect(platform.id)}
                  className={cn(
                    "flex items-center gap-4 p-4 rounded-xl border border-border bg-card enabled:hover:border-primary/40 enabled:hover:bg-secondary transition-colors text-start enabled:cursor-pointer",
                    connecting && "border-primary/40 bg-secondary",
                    connectingPlatform && !connecting && "opacity-50",
                  )}>
                  <div
                    className={`flex h-11 w-11 items-center justify-center rounded-lg flex-shrink-0 ${
                      platform.id === "youtube" ? "bg-white text-red-600" : `${platform.color} text-white`
                    }`}>
                    {connecting ? (
                      <Loader2 aria-hidden="true" className="size-5 motion-safe:animate-spin" />
                    ) : (
                      <PlatformIcon platform={platform.id} className="!h-8 !w-8" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-medium text-sm text-foreground truncate">{platform.name}</h4>
                    <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                      {connecting ? t("connecting") : description ? t(description) : platform.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={showForemDialog} onOpenChange={(open) => (open ? setShowForemDialog(true) : closeForemDialog())}>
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
              onClick={closeForemDialog}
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
            <DialogDescription>{t("cannotUndo")}</DialogDescription>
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
      <Dialog open={showTelegramDialog} onOpenChange={setShowTelegramDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="section-kicker">
              <span className="section-kicker-dot" />
              <span className="section-kicker-label">Telegram</span>
            </div>
            <DialogTitle className="text-xl tracking-tight">
              {t("connectNamedPlatform", { platform: "Telegram" })}
            </DialogTitle>
            <DialogDescription>{t("telegramConnectDescription")}</DialogDescription>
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
                dir="ltr"
                type="text"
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
            <Button onClick={handleTelegramConnect} disabled={connectTelegramMutation.isPending} className="flex-1">
              <span>{connectTelegramMutation.isPending ? t("connecting") : t("connect")}</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
