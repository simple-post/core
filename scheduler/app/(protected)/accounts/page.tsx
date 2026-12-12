"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Plus } from "lucide-react";
import { toast } from "sonner";

import { AccountAvatar } from "@/components/account-avatar";
import { AssistantConnectionHandoff } from "@/components/accounts/assistant-connection-handoff";
import { DiscordConnectDialog } from "@/components/accounts/discord-connect-dialog";
import { DiscourseConnectDialog } from "@/components/accounts/discourse-connect-dialog";
import { FarcasterConnectDialog } from "@/components/accounts/farcaster-connect-dialog";
import { GitHubConnectDialog } from "@/components/accounts/github-connect-dialog";
import { HiveConnectDialog } from "@/components/accounts/hive-connect-dialog";
import { InstagramReconnectDialog } from "@/components/accounts/instagram-reconnect-dialog";
import { InstanceTokenConnectDialog } from "@/components/accounts/instance-token-connect-dialog";
import { LemmyConnectDialog } from "@/components/accounts/lemmy-connect-dialog";
import { MatrixConnectDialog } from "@/components/accounts/matrix-connect-dialog";
import { NostrConnectDialog } from "@/components/accounts/nostr-connect-dialog";
import { PeerTubeConnectDialog } from "@/components/accounts/peertube-connect-dialog";
import { SteemConnectDialog } from "@/components/accounts/steem-connect-dialog";
import { HelpLink } from "@/components/help-link";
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
import { useWorkspaceIndex, workspaceHref } from "@/components/workspaces/switcher";
import { useAccounts } from "@/hooks/use-accounts";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { useConnectForem, useDisconnectAccount, useConnectTelegram } from "@/hooks/use-mutations";
import { PILOT_CONNECTION_FEATURES, recoveryReturnPath, resumeRecoveryHref } from "@/lib/accounts/reconnect-navigation";
import { SOCIAL_PLATFORMS, getPlatformById, getAccountDisplayName } from "@/lib/config";
import { useUiTranslation } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { logClientError } from "@/lib/logger/client";
import { oauthErrorKey } from "@/lib/oauth/error-messages";
import { queryKeys } from "@/lib/query-client";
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
  const handledReconnect = useRef(false);
  const [manualHandoff, setManualHandoff] = useState<{ platform: string; token: string } | null>(null);
  const [connectionError, setConnectionError] = useState<MessageKey | null>(null);
  const [recoveryReturnTo, setRecoveryReturnTo] = useState<string | null>(null);
  const { data: accounts = [], isLoading: loading, isError } = useAccounts(workspaceId);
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
  const [showDiscordDialog, setShowDiscordDialog] = useState(false);
  const [githubReconnect, setGithubReconnect] = useState<string>();
  const [showGitHubDialog, setShowGitHubDialog] = useState(false);
  const [showFarcasterDialog, setShowFarcasterDialog] = useState(false);
  const [showMatrixDialog, setShowMatrixDialog] = useState(false);
  const [showNostrDialog, setShowNostrDialog] = useState(false);
  const [showDiscourseDialog, setShowDiscourseDialog] = useState(false);
  const [showHiveDialog, setShowHiveDialog] = useState(false);
  const [showSteemDialog, setShowSteemDialog] = useState(false);
  const [showPeerTubeDialog, setShowPeerTubeDialog] = useState(false);
  const [showLemmyDialog, setShowLemmyDialog] = useState(false);
  const [tokenPlatform, setTokenPlatform] = useState<"mastodon" | "misskey" | null>(null);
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

  // Display platform choices on Accounts when coming from the checklist or an assistant.
  useEffect(() => {
    if (
      readOnly ||
      searchParams.has("handoffToken") ||
      searchParams.get("onboarding") !== "connect" ||
      searchParams.get("success") === "true"
    )
      return;
    onboardingConnection.current = true;
    setConnectStep("platform");
    router.replace(connectionReturn, { scroll: false });
  }, [connectionReturn, readOnly, router, searchParams]);

  useEffect(() => {
    if (connectStep === "instagram") directInstagramButton.current?.focus();
  }, [connectStep]);

  useEffect(() => {
    function restorePicker(event: PageTransitionEvent) {
      if (event.persisted) setConnectingPlatform(null);
    }
    window.addEventListener("pageshow", restorePicker);
    return () => window.removeEventListener("pageshow", restorePicker);
  }, []);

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
        switch (platform) {
          case "discord": {
            setShowDiscordDialog(true);
            break;
          }
          case "github": {
            setGithubReconnect(accountId);
            setShowGitHubDialog(true);
            break;
          }
          case "farcaster": {
            setShowFarcasterDialog(true);
            break;
          }
          case "matrix": {
            setShowMatrixDialog(true);
            break;
          }
          case "nostr": {
            setShowNostrDialog(true);
            break;
          }
          case "discourse": {
            setShowDiscourseDialog(true);
            break;
          }
          case "hive": {
            setShowHiveDialog(true);
            break;
          }
          case "misskey": {
            setTokenPlatform("misskey");
            break;
          }
          case "lemmy": {
            setShowLemmyDialog(true);
            break;
          }
          case "steem": {
            setShowSteemDialog(true);
            break;
          }
          case "peertube": {
            setShowPeerTubeDialog(true);
            break;
          }
          case "mastodon": {
            setTokenPlatform("mastodon");
            break;
          }
          case "forem": {
            setShowForemDialog(true);
            setForemError("");

            break;
          }
          default: {
            setShowTelegramDialog(true);
            setTelegramError("");
          }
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
    switch (platform) {
      case "discord": {
        setShowDiscordDialog(true);
        break;
      }
      case "github": {
        setGithubReconnect(undefined);
        setShowGitHubDialog(true);
        break;
      }
      case "farcaster": {
        setShowFarcasterDialog(true);
        break;
      }
      case "matrix": {
        setShowMatrixDialog(true);
        break;
      }
      case "nostr": {
        setShowNostrDialog(true);
        break;
      }
      case "discourse": {
        setShowDiscourseDialog(true);
        break;
      }
      case "hive": {
        setShowHiveDialog(true);
        break;
      }
      case "steem": {
        setShowSteemDialog(true);
        break;
      }
      case "peertube": {
        setShowPeerTubeDialog(true);
        break;
      }
      case "lemmy": {
        setShowLemmyDialog(true);
        break;
      }
      case "misskey": {
        setTokenPlatform("misskey");
        break;
      }
      case "mastodon": {
        setTokenPlatform("mastodon");
        break;
      }
      case "forem": {
        setShowForemDialog(true);
        break;
      }
      case "telegram": {
        setShowTelegramDialog(true);
        break;
      }
    }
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
    if (!requestedAccount || readOnly || loading) return;
    const account = accounts.find((item) => item.id === requestedAccount);
    if (account) {
      setAccountToDisconnect(account);
      setShowDisconnectDialog(true);
    }
    router.replace(accountsHref, { scroll: false });
  }, [accounts, accountsHref, loading, readOnly, router, searchParams]);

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
        <Dialog open={connectStep !== null} onOpenChange={(open) => setConnectStep(open ? "platform" : null)}>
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
            empty={accounts.length === 0 || isError}>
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
                  disconnect={() => handleDisconnectClick(account)}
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
                  name={getAccountDisplayName(account)}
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
                  }
                />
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

      {showDiscordDialog && (
        <DiscordConnectDialog
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "discord" ? manualHandoff.token : undefined}
          onClose={() => setShowDiscordDialog(false)}
          onConnected={() => {
            setShowDiscordDialog(false);
            router.replace(manualSuccessUrl("discord"), { scroll: false });
          }}
        />
      )}
      {showGitHubDialog && (
        <GitHubConnectDialog
          reconnectAccountId={githubReconnect}
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "github" ? manualHandoff.token : undefined}
          onClose={() => setShowGitHubDialog(false)}
        />
      )}
      {showFarcasterDialog && (
        <FarcasterConnectDialog
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "farcaster" ? manualHandoff.token : undefined}
          onClose={() => setShowFarcasterDialog(false)}
          onConnected={() => {
            setShowFarcasterDialog(false);
            router.replace(manualSuccessUrl("farcaster"), { scroll: false });
          }}
        />
      )}
      {showMatrixDialog && (
        <MatrixConnectDialog
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "matrix" ? manualHandoff.token : undefined}
          onClose={() => setShowMatrixDialog(false)}
          onConnected={() => {
            setShowMatrixDialog(false);
            router.replace(manualSuccessUrl("matrix"), { scroll: false });
          }}
        />
      )}
      {showNostrDialog && (
        <NostrConnectDialog
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "nostr" ? manualHandoff.token : undefined}
          onClose={() => setShowNostrDialog(false)}
          onConnected={() => {
            setShowNostrDialog(false);
            router.replace(manualSuccessUrl("nostr"), { scroll: false });
          }}
        />
      )}
      {showDiscourseDialog && (
        <DiscourseConnectDialog
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "discourse" ? manualHandoff.token : undefined}
          onClose={() => setShowDiscourseDialog(false)}
          onConnected={() => {
            setShowDiscourseDialog(false);
            router.replace(manualSuccessUrl("discourse"), { scroll: false });
          }}
        />
      )}
      {showHiveDialog && (
        <HiveConnectDialog
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "hive" ? manualHandoff.token : undefined}
          onClose={() => setShowHiveDialog(false)}
          onConnected={() => {
            setShowHiveDialog(false);
            router.replace(manualSuccessUrl("hive"), { scroll: false });
          }}
        />
      )}
      {showSteemDialog && (
        <SteemConnectDialog
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "steem" ? manualHandoff.token : undefined}
          onClose={() => setShowSteemDialog(false)}
          onConnected={() => {
            setShowSteemDialog(false);
            router.replace(manualSuccessUrl("steem"), { scroll: false });
          }}
        />
      )}
      {showPeerTubeDialog && (
        <PeerTubeConnectDialog
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "peertube" ? manualHandoff.token : undefined}
          onClose={() => setShowPeerTubeDialog(false)}
          onConnected={() => {
            setShowPeerTubeDialog(false);
            router.replace(manualSuccessUrl("peertube"), { scroll: false });
          }}
        />
      )}
      {showLemmyDialog && (
        <LemmyConnectDialog
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === "lemmy" ? manualHandoff.token : undefined}
          onClose={() => setShowLemmyDialog(false)}
          onConnected={() => {
            setShowLemmyDialog(false);
            router.replace(manualSuccessUrl("lemmy"), { scroll: false });
          }}
        />
      )}
      {tokenPlatform && (
        <InstanceTokenConnectDialog
          platform={tokenPlatform}
          workspaceId={workspaceId}
          handoffToken={manualHandoff?.platform === tokenPlatform ? manualHandoff.token : undefined}
          onClose={() => setTokenPlatform(null)}
          onConnected={() => {
            setTokenPlatform(null);
            router.replace(manualSuccessUrl(tokenPlatform), { scroll: false });
          }}
        />
      )}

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
