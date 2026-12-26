import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { Feature } from "@prisma/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Plus, RefreshCw, Settings2, ArrowLeft, Film } from "lucide-react";
import { Toaster } from "sonner";

import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { queryKeys } from "@/lib/query-client";

import { DashboardStatusTabs } from "../../components/dashboard-status-tabs";
import { OnboardingDialog, OnboardingGuide } from "../../components/onboarding/onboarding-guide";
import { useStoredOnboardingDismissal } from "../../components/onboarding/use-stored-onboarding-dismissal";
import { ScheduleCalendarProvider } from "../../components/schedule-calendar-context";
import { PostCategoryBadge } from "../../components/scheduling/post-category-badge";
import { Button } from "../../components/ui/button";
import { ConfirmProvider } from "../../components/ui/confirm";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Input } from "../../components/ui/input";
import { Tabs, TabsContent } from "../../components/ui/tabs";
import { AccountAvatarView } from "../../components/visual/account-avatar";
import { AccountCardActions, AccountCardView } from "../../components/visual/account-card";
import { AccountsSection, ConnectingAccountDialog } from "../../components/visual/accounts-section";
import {
  SimplePostBrand,
  WorkspaceHeader,
  WorkspaceNavigation,
  type WorkspaceSection,
} from "../../components/visual/navigation";
import { ALL_SOCIAL_PLATFORMS, getAccountDisplayName, getPlatformName } from "../../components/visual/platforms";
import { PostCardView } from "../../components/visual/post-card";
import { PostCardActions } from "../../components/visual/post-card-actions";
import { postCardAccounts, postCardDateLabel } from "../../components/visual/post-card-summary";
import { EmptyPosts, PostsDashboardBody } from "../../components/visual/posts-dashboard";
import { PostListFooter } from "../../components/visual/posts-pagination";
import { SectionNavigation } from "../../components/visual/section-link";
import { TrialBannerView } from "../../components/visual/trial-banner";
import { UserMenuLinks } from "../../components/visual/user-menu-links";
import { workspaceHref } from "../../components/workspaces/workspace-href";
import { UiLocaleProvider } from "../../lib/i18n/client";
import { WIDGET_USER_ID } from "../adapters/auth-client";
import { connectApi } from "../api-bridge";

import { Calendar } from "./calendar";
import { Editor } from "./editor";
import { askChat, attachSelection, callTool, isWorkspaceLaunch, restoreEditorHint, useExtensionHost } from "./host";
import { PersonalCategoryFilter } from "./scheduling-dashboard";
import { ScopedWorkspaceSettings, WorkspaceInbox, WorkspaceTeamAccounts, WidgetWorkspaceSwitcher } from "./sections";
import { ScheduleWorkspacePicker, TeamCalendar } from "./team-calendar";
import { WidgetTeamWorkspace, type TeamView } from "./team-workspace";
import { useWorkspaceAccounts } from "./use-workspace-accounts";

import type { EditorData, WorkspaceData } from "./types";
import type { SourceCopy } from "../../lib/i18n/source-copy";
import type { PostingMode } from "../../types";
import type { ScheduleData, ScheduleEntry } from "../schedule";
import "./design-system.css";
import "./workspace.css";

const WorkspaceAnalytics = lazy(() =>
  import("./analytics-section").then((module) => ({ default: module.WorkspaceAnalytics })),
);

const StandalonePhotoVideo = lazy(() =>
  import("./photo-video").then((module) => ({ default: module.StandalonePhotoVideo })),
);

export function Workspace({ editorOnly = false }: { editorOnly?: boolean }) {
  const [workspaceOpened, setWorkspaceOpened] = useState(false);
  const chooserOnly = editorOnly && !workspaceOpened;
  const { app, launch, setLaunch, login, noteLogin, incoming, error, toolError, setToolError, locale, messages, t } =
    useExtensionHost<WorkspaceData>();
  const copy = t as SourceCopy;
  const [editor, setEditor] = useState<EditorData | null>(null);
  const [photoVideoOpen, setPhotoVideoOpen] = useState<boolean>();
  const showPhotoVideo = Boolean(launch?.photoVideoEnabled && (photoVideoOpen ?? launch.openPhotoVideo));
  const [connectingAccount, setConnectingAccount] = useState(false);
  const [startingConnection, setStartingConnection] = useState<string>();
  const [showConnectOptions, setShowConnectOptions] = useState(false);
  const [resumeWelcome, setResumeWelcome] = useState(false);
  const [teamSchedule, setTeamSchedule] = useState<ScheduleData | null>(null);
  const [teamView, setTeamView] = useState<TeamView | null>(null);
  const [selected, setSelected] = useState<ScheduleEntry | null>(null);
  const [chosenPosts, setChosenPosts] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState<WorkspaceSection | "workspace-settings">("posts");
  const [settingsAnchor, setSettingsAnchor] = useState<string>();
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  // The web app's own feature list decides what is shown. The server enforces it again.
  const features = launch?.features;
  const hasFeature = (feature: Feature) => Boolean(features?.includes(feature));
  const teams = hasFeature(Feature.TEAM_WORKSPACES);
  const bigBang = hasFeature(Feature.BIGBANG);
  const latestLaunch = useRef(launch);
  // Layout effects run before the shared components' first requests.
  useLayoutEffect(() => {
    latestLaunch.current = launch;
  }, [launch]);
  useLayoutEffect(() => {
    if (app) return connectApi(app, () => latestLaunch.current!);
  }, [app]);
  const featureKey = features?.join(",");
  useLayoutEffect(() => {
    if (featureKey !== undefined)
      client.setQueryData(["features", WIDGET_USER_ID], featureKey ? featureKey.split(",") : []);
  }, [client, featureKey]);
  const trialUsage = JSON.stringify(launch?.trial ?? null);
  useEffect(() => {
    void client.invalidateQueries({ queryKey: queryKeys.billing });
  }, [client, trialUsage]);
  const accountSync = useWorkspaceAccounts(app, Boolean(launch), connectingAccount);
  const accounts = accountSync.data?.accounts ?? launch?.accounts ?? [];
  const connectionLinks = accountSync.data?.connectionLinks ?? [];
  const noAccounts = accountSync.data?.accounts.length === 0 && !accountSync.failed;
  const [settings, setSettings] = useState(false);
  const [zone, setZone] = useState("");
  const restored = useRef(false);
  const guessedZone = useRef(false);
  const requested = useRef<string | null>(null);
  const [slotTime, setSlotTime] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<PostingMode>();
  const launchError = error?.message ?? toolError;
  const onboarding = launch?.onboarding;
  const { dismissed, dismiss, ready } = useStoredOnboardingDismissal(
    onboarding ? `simplepost:onboarding:dismissed:v1:workspace:${onboarding.dismissalId}` : null,
  );
  const showOnboarding =
    !!app &&
    !chooserOnly &&
    !editor &&
    !showPhotoVideo &&
    !teamSchedule &&
    section === "posts" &&
    !!launch?.canWrite &&
    !!accountSync.data &&
    (!accountSync.failed || accounts.length > 0) &&
    !!onboarding &&
    launch.hasPost === false &&
    ready &&
    !dismissed;

  useEffect(() => {
    if (ready && !dismissed && launch?.hasPost) dismiss();
  }, [ready, dismissed, launch?.hasPost, dismiss]);

  useEffect(() => {
    if (!resumeWelcome || !accountSync.data?.accounts.length) return;
    setResumeWelcome(false);
    setConnectingAccount(false);
    setShowConnectOptions(false);
    setSection("posts");
  }, [accountSync.data, resumeWelcome]);

  useEffect(() => {
    if (!connectingAccount) return;
    const timeout = window.setTimeout(() => setConnectingAccount(false), 120_000);
    return () => window.clearTimeout(timeout);
  }, [connectingAccount]);

  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  // Until a timezone is saved the server answers in UTC. Slots belong to the user's clock.
  const slotZone = launch && !launch.preferences.timeZoneConfirmed ? browserZone : launch?.schedule.timeZone;
  const loadLaunch = useCallback(async () => {
    if (!app) return;
    setBusy(true);
    setToolError(null);
    try {
      const data = await callTool<WorkspaceData>(
        app,
        "get_simplepost_workspace",
        {},
        "structuredContent",
        undefined,
        noteLogin,
      );
      if (!isWorkspaceLaunch(data)) throw new Error(copy("The publishing workspace returned incomplete data."));
      setLaunch((current) => current ?? data);
    } catch (error_) {
      setToolError(error_ instanceof Error ? error_.message : String(error_));
    } finally {
      setBusy(false);
    }
  }, [app, copy, noteLogin, setLaunch, setToolError]);

  useEffect(() => {
    if (!app || launch || launchError || busy) return;
    // Prefer the opening result. Recover once only if the connected host never
    // delivers it; explicit failures need a user retry rather than a retry loop.
    const timeout = window.setTimeout(() => void loadLaunch(), 5000);
    return () => window.clearTimeout(timeout);
  }, [app, launch, launchError, busy, loadLaunch]);

  const act = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setNotice("");
    try {
      await action();
    } catch (error_) {
      setNotice(error_ instanceof Error ? error_.message : String(error_));
    } finally {
      setBusy(false);
    }
  }, []);
  const refresh = useCallback(
    async (overrides: Record<string, unknown> = {}, background = false) => {
      if (!app || !launch) return;
      const data = await callTool<WorkspaceData>(
        app,
        "get_simplepost_workspace",
        {
          view: launch.schedule.view,
          date: launch.schedule.anchorDate,
          timeZone: slotZone,
          status: launch.posts.status === "single" || launch.posts.status === "all" ? "drafts" : launch.posts.status,
          page: launch.posts.pagination?.page,
          limit: launch.posts.pagination?.limit,
          categoryId: launch.categoryId ?? undefined,
          ...overrides,
        },
        "structuredContent",
        undefined,
        noteLogin,
      );
      setLaunch((current) => (background && current !== launch ? current : data));
    },
    [app, launch, noteLogin, setLaunch, slotZone],
  );
  const synchronizeDashboard = useEffectEvent(async () => {
    if (!busy && !editor && !showPhotoVideo && !teamSchedule) await refresh({}, true);
  });
  const hasLaunch = Boolean(launch);
  const needsDashboardRefresh = hasLaunch && !(launch?.postCounts && launch.features);
  useEffect(() => {
    if (!app || !hasLaunch) return;
    let refreshing = false;
    async function sync() {
      if (refreshing || document.visibilityState !== "visible") return;
      refreshing = true;
      try {
        await synchronizeDashboard();
      } catch {
        // Keep the last dashboard available and retry when the host resumes.
      } finally {
        refreshing = false;
      }
    }
    if (needsDashboardRefresh) void sync();
    const timer = window.setInterval(sync, showOnboarding ? 5000 : 60_000);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
    // Effect Events read the current workspace without re-registering listeners.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, hasLaunch, needsDashboardRefresh, showOnboarding]);
  const openEditor = useCallback(
    async (postId?: string, proposedTime: string | null = null, mode?: PostingMode) => {
      if (!app || !launch?.canWrite) return;
      const data = await callTool<EditorData>(app, "start_post_editor_session", postId ? { postId } : {});
      setSlotTime(proposedTime);
      setEditorMode(mode);
      setEditor(data);
    },
    [app, launch?.canWrite],
  );
  useEffect(() => {
    if (!app || !launch || launch.openPhotoVideo || restored.current) return;
    restored.current = true;
    const sessionId = restoreEditorHint()?.sessionId;
    if (sessionId && !launch.requestedPostId)
      void act(async () => {
        setEditor(await callTool<EditorData>(app, "read_post_editor_session", { sessionId }));
      });
  }, [app, launch, act, openEditor]);
  useEffect(() => {
    if (!app || !launch?.requestedPostId || requested.current === launch.requestedPostId) return;
    requested.current = launch.requestedPostId;
    setTeamSchedule(null);
    void attachSelection(app, null).catch(() => {});
    void act(() => openEditor(launch.requestedPostId!));
  }, [app, launch, act, openEditor]);
  useEffect(() => {
    if (!app) return;
    const onContext = (context: Record<string, unknown>) => {
      if (context["openai/modelContext"] === null) {
        setSelected(null);
        setChosenPosts([]);
      }
    };
    app.addEventListener("hostcontextchanged", onContext);
    return () => app.removeEventListener("hostcontextchanged", onContext);
  }, [app]);
  useEffect(() => {
    if (!app || !launch || launch.preferences.timeZoneConfirmed || guessedZone.current) return;
    guessedZone.current = true;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    async function confirmTimeZone() {
      if (!app || !launch) return;
      if (launch.canWrite) await callTool(app, "update_simplepost_settings", { set: { timeZone } });
      const next = await callTool<WorkspaceData>(app, "get_simplepost_workspace", {
        view: launch.schedule.view,
        date: launch.schedule.anchorDate,
        timeZone,
        status: launch.posts.status === "all" || launch.posts.status === "single" ? "drafts" : launch.posts.status,
      });
      setLaunch((current) => (current === launch ? next : current));
    }
    void confirmTimeZone().catch(() => {
      // The calendar can keep using its existing timezone until settings respond.
    });
  }, [app, launch, setLaunch]);
  if (!launch)
    return (
      <main className="sp-workspace">
        {launchError ? (
          <div role="alert" className="sp-notice">
            <p>{launchError}</p>
            {app ? (
              <Button variant="outline" disabled={busy} onClick={() => void loadLaunch()}>
                {locale === "en" ? "Retry" : t("retry")}
              </Button>
            ) : (
              <p>{t("workspaceReconnect")}</p>
            )}
          </div>
        ) : (
          <p role="status">{t("openWorkspace")}</p>
        )}
      </main>
    );

  const activeSchedule = teamSchedule ?? launch.schedule;
  async function switchWorkspace(workspaceId?: string) {
    if (!app || !launch || busy) return false;
    let changed = false;
    await act(async () => {
      if (workspaceId) {
        const next = await callTool<ScheduleData>(app, "get_schedule", {
          workspaceId,
          view: activeSchedule.view,
          date: activeSchedule.anchorDate,
          timeZone: activeSchedule.timeZone,
        });
        setTeamSchedule(next);
      } else {
        await refresh({
          view: activeSchedule.view,
          date: activeSchedule.anchorDate,
          timeZone: activeSchedule.timeZone,
        });
        setTeamSchedule(null);
      }
      setSelected(null);
      setChosenPosts([]);
      setSettings(false);
      setTeamView(null);
      changed = true;
      void attachSelection(app, workspaceId ? { workspaceId } : null).catch(() => {});
    });
    return changed;
  }

  async function navigateTeam(input: Record<string, unknown> = {}) {
    if (!app || !teamSchedule?.workspace?.id) return;
    const next = await callTool<ScheduleData>(app, "get_schedule", {
      view: teamSchedule.view,
      date: teamSchedule.anchorDate,
      timeZone: teamSchedule.timeZone,
      ...input,
      workspaceId: teamSchedule.workspace.id,
    });
    setTeamSchedule((current) => (current?.workspace?.id === teamSchedule.workspace?.id ? next : current));
  }

  const workspaceId = teamSchedule?.workspace?.id ?? undefined;
  const canManageTeam = teamSchedule?.workspacePermissions?.canSchedule === true;
  const selection = {
    selectedSlot:
      selected?.kind === "slot"
        ? { at: selected.at, timeZone: launch!.schedule.timeZone, localTime: selected.localTime }
        : null,
    postIds: chosenPosts,
    selectedPostId: selected?.postId ?? null,
  };
  function select(entry: ScheduleEntry) {
    setSelected(entry);
    if (app)
      void attachSelection(app, {
        ...selection,
        selectedPostId: entry.postId,
        selectedSlot: entry.kind === "slot" ? { at: entry.at, timeZone: launch!.schedule.timeZone } : null,
      }).catch(() => {});
  }
  const canCompose = launch.canWrite && !workspaceId;
  const openLink = app ? (url: string) => void app.openLink({ url }) : undefined;
  function navigateSection(id: WorkspaceSection | "workspace-settings") {
    // Library files are served to a signed-in browser session, so the library opens on the web.
    if (id === "media") {
      openLink?.(`${appOrigin}${workspaceHref("/media", workspaceId)}`);
      return;
    }
    setSettingsAnchor(undefined);
    setSection(id);
    setTeamView(null);
    setSettings(false);
    setSelected(null);
    setChosenPosts([]);
    if (app) void attachSelection(app, workspaceId ? { workspaceId } : null).catch(() => {});
    if (id === "accounts" && !workspaceId) void accountSync.refresh();
  }
  function followLink(href: string) {
    const url = new URL(href, appOrigin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    // The open editor covers every section, so its links open on the web and leave the post in place.
    if (editor) {
      openLink?.(url.href);
      return;
    }
    const scope = url.searchParams.get("workspace") ?? undefined;
    const isSectionLink = url.origin === appOrigin && [...url.searchParams.keys()].every((key) => key === "workspace");
    if (isSectionLink && url.pathname === "/accounts" && scope === workspaceId) navigateSection("accounts");
    else if (isSectionLink && url.pathname === "/workspaces/settings" && teams && (!url.hash || bigBang)) {
      const open = () => {
        navigateSection("workspace-settings");
        setSettingsAnchor(url.hash.slice(1) || undefined);
      };
      if (scope === workspaceId) open();
      else
        void switchWorkspace(scope).then((changed) => {
          if (changed) open();
        });
    } else if (
      url.origin === appOrigin &&
      teams &&
      workspaceId &&
      scope === workspaceId &&
      url.pathname.startsWith("/posts/")
    ) {
      const [id, mode] = url.pathname.slice("/posts/".length).split("/");
      if (id) {
        setSection("posts");
        setTeamView({
          kind: "post",
          id: decodeURIComponent(id),
          review: url.searchParams.get("review") === "1",
          editing: mode === "edit",
        });
      }
    } else openLink?.(url.href);
  }
  const connectionPlatforms = ALL_SOCIAL_PLATFORMS.filter((platform) =>
    connectionLinks.some((link) => link.platform === platform.id),
  );
  function connectPlatform(platform: string) {
    if (!app) return;
    setStartingConnection(platform);
    void act(async () => {
      try {
        const data = await accountSync.refresh();
        const link = data?.connectionLinks.find((entry) => entry.platform === platform);
        if (!link) throw new Error(copy("Failed to fetch accounts"));
        await app.openLink({ url: link.url });
        setConnectingAccount(true);
      } finally {
        setStartingConnection(undefined);
      }
    });
  }
  const appOrigin = new URL(launch.accountsUrl).origin;
  const slotsUrl = `${appOrigin}/workspaces/settings${workspaceId ? "?workspace=" + encodeURIComponent(workspaceId) : ""}#posting-slots`;
  const status = launch.posts.status;
  const activeDashboardTab =
    status === "posted" ? "past" : status === "scheduled" || status === "failed" ? status : "drafts";
  const postsView = (
    <section className="space-y-4" aria-label={t("savedPosts")}>
      <h2 className="sp-sr-only">
        {t(
          chooserOnly || activeDashboardTab === "drafts"
            ? "draftsAndCopies"
            : activeDashboardTab === "past"
              ? "postPublished"
              : activeDashboardTab === "failed"
                ? "postFailed"
                : "postScheduled",
        )}
      </h2>
      {launch.posts.posts.length === 0 ? (
        <EmptyPosts type={activeDashboardTab} />
      ) : (
        launch.posts.posts.map((post) => {
          // Only the web app may change a post with YouTube.
          const edit = (mode?: PostingMode) =>
            post.accounts.some((account) => account.platform === "youtube")
              ? app?.openLink({ url: `${appOrigin}/posts/${encodeURIComponent(post.id)}/edit` })
              : openEditor(post.id, null, mode);
          return (
            <PostCardView
              key={post.id}
              post={{
                message: post.message,
                status: post.status,
                media: post.media ?? [],
                quotePostId: post.quotePostId,
              }}
              {...postCardAccounts(
                post.accounts.map((account) => ({
                  ...account,
                  email: null,
                  platformAccountId: getPlatformName(account.platform),
                })),
              )}
              metrics={
                bigBang && post.category ? <PostCategoryBadge category={post.category} className="mt-2" /> : null
              }
              dateLabel={postCardDateLabel(post, locale, copy, launch.schedule.timeZone)}
              waitingForTikTok={post.recovery?.state === "waiting"}
              selection={
                <input
                  type="checkbox"
                  aria-label={t("selectPost", { post: post.message.slice(0, 60) || t("untitledPost") })}
                  checked={chosenPosts.includes(post.id)}
                  onChange={(event) => {
                    const ids = event.target.checked
                      ? [...chosenPosts, post.id].slice(0, 20)
                      : chosenPosts.filter((id) => id !== post.id);
                    setChosenPosts(ids);
                    if (app) void attachSelection(app, { ...selection, postIds: ids }).catch(() => {});
                  }}
                />
              }
              actions={
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || ((post.status === "draft" || post.status === "scheduled") && !canCompose)}
                    onClick={() =>
                      void act(async () => {
                        await (post.status === "draft" || post.status === "scheduled"
                          ? edit()
                          : app?.openLink({ url: `${launch.accountsUrl.split("/accounts")[0]}/posts/${post.id}` }));
                      })
                    }>
                    {post.status === "draft" || post.status === "scheduled" ? t("edit") : t("viewResults")}
                  </Button>

                  {app && canCompose && (
                    <PostCardActions
                      status={post.status}
                      onPublish={() => void act(async () => void (await edit("now")))}
                      onSchedule={() => void act(async () => void (await edit("schedule")))}
                      onEdit={() =>
                        void act(async () => {
                          await (post.status === "failed"
                            ? app.openLink({ url: `${appOrigin}/posts/${encodeURIComponent(post.id)}/edit` })
                            : edit());
                        })
                      }
                      onQuote={() =>
                        void app.openLink({ url: `${appOrigin}/schedule?quotePostId=${encodeURIComponent(post.id)}` })
                      }
                      onDelete={() =>
                        void app.openLink({ url: `${appOrigin}/posts/${encodeURIComponent(post.id)}?action=delete` })
                      }
                    />
                  )}
                </>
              }
            />
          );
        })
      )}
      {launch.posts.pagination && launch.posts.posts.length > 0 && (
        <PostListFooter
          pagination={launch.posts.pagination}
          pageSize={launch.posts.pagination.limit}
          isFetching={busy}
          onPageChange={(page) => void act(() => refresh({ page }))}
          onPageSizeChange={(limit) => void act(() => refresh({ limit, page: 1 }))}
        />
      )}
      {launch.recovery.length > 0 ? (
        <details className="space-y-2">
          <summary>{t("recoverCopy")}</summary>
          {launch.recovery.map((session) => (
            <Button
              variant="outline"
              size="sm"
              key={session.id}
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  if (app)
                    setEditor(await callTool<EditorData>(app, "read_post_editor_session", { sessionId: session.id }));
                })
              }>
              {session.message || t("untitledCopy")} · {new Date(session.updatedAt).toLocaleString(locale)}
            </Button>
          ))}
        </details>
      ) : null}
    </section>
  );
  const content = (
    <main className="sp-workspace sp-dashboard">
      <header className="simplepost-visual bg-background/80">
        <WorkspaceHeader
          brand={<SimplePostBrand logoSrc={`${appOrigin}/simplepost-logo.png`} showName={false} />}
          switcher={
            editor || showPhotoVideo || chooserOnly ? undefined : teams && app ? (
              <WidgetWorkspaceSwitcher
                app={app}
                brandLogo={`${appOrigin}/simplepost-logo.png`}
                workspaceId={workspaceId}
                canCollaborate={Boolean(launch.canCollaborate)}
                onSwitch={switchWorkspace}
                onCreated={(id) => {
                  setSection("posts");
                  return switchWorkspace(id);
                }}
              />
            ) : (
              <ScheduleWorkspacePicker data={activeSchedule} busy={busy} onChange={(id) => void switchWorkspace(id)} />
            )
          }
          navigation={
            editor || showPhotoVideo || chooserOnly ? undefined : (
              <WorkspaceNavigation
                mobileBar
                mediaOpensWeb
                active={section === "workspace-settings" ? null : section}
                includeMedia={
                  hasFeature(Feature.MEDIA) && (!workspaceId || teamSchedule?.workspacePermissions?.canEdit === true)
                }
                includeInbox={hasFeature(Feature.SOCIAL_INBOX)}
                showAnalytics={hasFeature(Feature.POST_ANALYTICS)}
                renderItem={({ id, label, className, children }) => (
                  <button
                    type="button"
                    aria-label={label}
                    aria-pressed={id === section}
                    className={className}
                    onClick={() => navigateSection(id)}>
                    {children}
                  </button>
                )}
              />
            )
          }
          actions={
            editor || showPhotoVideo ? undefined : (
              <>
                {(canCompose || (teams && teamSchedule?.workspacePermissions?.canEdit)) && (
                  <Button
                    size="sm"
                    className="size-11 gap-2 px-0 lg:h-9 lg:w-auto lg:px-3"
                    aria-label={t("createPost")}
                    disabled={!app || busy}
                    onClick={() => {
                      if (workspaceId) {
                        setSection("posts");
                        setTeamView({ kind: "compose" });
                      } else void act(() => openEditor());
                    }}>
                    <Plus className="size-4" />
                    <span className="hidden lg:inline">{t("createPost")}</span>
                  </Button>
                )}
                {launch.photoVideoEnabled && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="size-11 gap-2 px-0 lg:h-9 lg:w-auto lg:px-3"
                    aria-label={copy("Create video")}
                    disabled={!app || busy}
                    onClick={() => setPhotoVideoOpen(true)}>
                    <Film className="size-4" />
                    <span className="hidden lg:inline">{copy("Create video")}</span>
                  </Button>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 rounded-full bg-secondary text-xs"
                      aria-label={t("settings")}>
                      {launch.profileInitial?.toLocaleUpperCase(locale) || "SP"}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="max-w-72">
                    {(login?.name || login?.email) && (
                      <>
                        <DropdownMenuLabel>
                          <span className="block text-xs font-normal text-muted-foreground">
                            {copy("Signed in to SimplePost as")}
                          </span>
                          {login.name && <bdi className="block text-sm font-medium wrap-anywhere">{login.name}</bdi>}
                          {login.email && (
                            <bdi className="block text-xs font-normal text-muted-foreground wrap-anywhere">
                              {login.email}
                            </bdi>
                          )}
                        </DropdownMenuLabel>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    <DropdownMenuItem
                      disabled={busy}
                      onSelect={() =>
                        void act(async () => {
                          await Promise.all([refresh(), accountSync.refresh()]);
                        })
                      }>
                      <RefreshCw className="size-4" /> {t("refresh")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => {
                        setZone(
                          launch.preferences.timeZoneConfirmed
                            ? launch.preferences.timeZone
                            : Intl.DateTimeFormat().resolvedOptions().timeZone,
                        );
                        setSettings(!settings);
                      }}>
                      <Settings2 className="size-4" /> {t("preferences")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                      {copy("Opens in the SimplePost web app")}
                    </DropdownMenuLabel>
                    <UserMenuLinks billing={Boolean(launch.hostedBilling)} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )
          }
        />
      </header>
      <div className={`mx-auto px-[clamp(18px,4vw,48px)] py-6 ${showPhotoVideo ? "max-w-[1560px]" : "max-w-6xl"}`}>
        {error && (
          <div role="alert" className="sp-notice">
            <p>{error.message}</p>
            <p>{t("workspaceReconnect")}</p>
          </div>
        )}
        {!app && !error && <p role="status">{t("openWorkspace")}</p>}
        {notice ? (
          <div role="alert" className="sp-notice">
            {notice}
          </div>
        ) : null}
        {settings ? (
          <section className="sp-settings" aria-label={t("publishingPreferences")}>
            <h2>{t("publishingPreferences")}</h2>
            <label>
              {t("timezone")}
              <Input
                dir="ltr"
                value={zone}
                onChange={(event) => setZone(event.target.value)}
                placeholder="Europe/Berlin"
                list="sp-timezones"
              />
            </label>
            <datalist id="sp-timezones">
              {[
                "UTC",
                "Europe/Berlin",
                "Europe/London",
                "America/New_York",
                "America/Los_Angeles",
                "Asia/Tokyo",
                "Australia/Sydney",
              ].map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
            <p>{t("timezoneEffect")}</p>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !launch.canWrite || !zone.trim()}
              className="sp-primary"
              onClick={() =>
                void act(async () => {
                  if (app) {
                    await callTool(app, "update_simplepost_settings", { set: { timeZone: zone } });
                    await refresh({ timeZone: zone });
                    setSettings(false);
                  }
                })
              }>
              {t("saveTimezone")}
            </Button>
            <label>
              {t("defaultCalendarView")}
              <select
                disabled={busy || !launch.canWrite}
                value={launch.preferences.calendarView}
                onChange={(event) =>
                  void act(async () => {
                    if (app) {
                      await callTool(app, "update_simplepost_settings", { set: { calendarView: event.target.value } });
                      await refresh({ view: event.target.value });
                    }
                  })
                }>
                {(["day", "week", "month"] as const).map((view) => (
                  <option key={view} value={view}>
                    {t(view)}
                  </option>
                ))}
              </select>
            </label>
            <fieldset disabled={busy || !launch.canWrite}>
              <legend>{t("defaultDestinations")}</legend>
              {accounts.map((account) => (
                <label key={account.accountId}>
                  <input
                    type="checkbox"
                    checked={launch.preferences.defaultAccountIds.includes(account.accountId)}
                    onChange={(event) =>
                      void act(async () => {
                        if (app) {
                          const ids = event.target.checked
                            ? [...launch.preferences.defaultAccountIds, account.accountId]
                            : launch.preferences.defaultAccountIds.filter((id) => id !== account.accountId);
                          await callTool(app, "update_simplepost_settings", { set: { defaultAccountIds: ids } });
                          await refresh();
                        }
                      })
                    }
                  />
                  <bdi>{account.displayName ?? account.username ?? account.platform}</bdi> ·{" "}
                  {getPlatformName(account.platform)}
                </label>
              ))}
            </fieldset>
          </section>
        ) : null}
        {showPhotoVideo && app ? (
          <section aria-label="Simple Video">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setPhotoVideoOpen(false);
                setWorkspaceOpened(true);
              }}>
              <ArrowLeft size={14} /> {t("backWorkspace")}
            </Button>
            <Suspense fallback={<p role="status">{copy("Opening video editor…")}</p>}>
              <StandalonePhotoVideo app={app} />
            </Suspense>
          </section>
        ) : editor && app ? (
          <Editor
            key={editor.sessionId}
            initial={editor}
            app={app}
            accounts={accounts}
            timeZone={slotZone ?? launch.schedule.timeZone}
            proposedTime={slotTime}
            initialMode={editorMode}
            incoming={incoming}
            canValidate={launch.canValidate}
            canWrite={launch.canWrite}
            settingsUrl={slotsUrl}
            onConnectAccount={
              canCompose && noAccounts
                ? () =>
                    void act(async () => {
                      await app.openLink({ url: launch.accountsUrl });
                    })
                : undefined
            }
            startVideo={launch.openVideo && launch.requestedPostId === editor.postId}
            videoEditorUrl={
              launch.videoEditorUrl ??
              (editor.postId
                ? `${new URL(launch.accountsUrl).origin}/posts/${editor.postId}/edit`
                : new URL(launch.accountsUrl).origin)
            }
            onClose={() => {
              setEditor(null);
              setSlotTime(null);
              setEditorMode(undefined);
              setWorkspaceOpened(true);
            }}
            onCommitted={(next) => {
              setEditor(next);
              if (next.postId) dismiss();
              void client.invalidateQueries({ queryKey: ["posting-slots"] });
              void client.invalidateQueries({ queryKey: ["categories"] });
              void act(() => refresh());
            }}
          />
        ) : (
          <>
            {chooserOnly ? (
              <>
                <div className="sp-page-heading">
                  <Button variant="outline" size="sm" onClick={() => setWorkspaceOpened(true)}>
                    <ArrowLeft size={14} /> {t("backWorkspace")}
                  </Button>
                  <h1>{t("chooseDraft")}</h1>
                </div>
                {postsView}
              </>
            ) : (
              <>
                {section === "workspace-settings" && app && teams && (
                  <ScopedWorkspaceSettings
                    key={workspaceId ?? "personal"}
                    app={app}
                    workspaceId={workspaceId}
                    canCollaborate={Boolean(launch.canCollaborate)}
                    anchor={settingsAnchor}
                    onBack={() => navigateSection("posts")}
                    onLeave={() => {
                      setSection("posts");
                      return switchWorkspace();
                    }}
                  />
                )}
                {section === "posts" && workspaceId && app && teams && (
                  <WidgetTeamWorkspace
                    key={workspaceId}
                    app={app}
                    workspaceId={workspaceId}
                    appOrigin={appOrigin}
                    canCollaborate={Boolean(launch.canCollaborate)}
                    view={teamView}
                    onChange={setTeamView}
                  />
                )}
                {section === "posts" && workspaceId && app && teamSchedule && !teams && (
                  <TeamCalendar
                    key={workspaceId}
                    workspaceId={workspaceId}
                    app={app}
                    data={teamSchedule}
                    busy={busy}
                    onNavigate={(input) => void act(() => navigateTeam(input))}
                    onRefresh={() => navigateTeam()}
                  />
                )}
                {section === "analytics" && app && hasFeature(Feature.POST_ANALYTICS) && (
                  <Suspense fallback={<p role="status">{t("loading")}</p>}>
                    <WorkspaceAnalytics
                      key={workspaceId ?? "personal"}
                      app={app}
                      workspaceId={workspaceId}
                      canManage={workspaceId ? canManageTeam : launch.canWrite}
                    />
                  </Suspense>
                )}
                {section === "inbox" && app && hasFeature(Feature.SOCIAL_INBOX) && (
                  <WorkspaceInbox
                    key={workspaceId ?? "personal"}
                    app={app}
                    workspaceId={workspaceId}
                    canManage={workspaceId ? canManageTeam : launch.canWrite}
                  />
                )}
                {section === "accounts" && workspaceId && app && (
                  <WorkspaceTeamAccounts
                    key={workspaceId}
                    app={app}
                    workspaceId={workspaceId}
                    canManage={canManageTeam}
                  />
                )}
                {section === "posts" && !workspaceId && (
                  <PostsDashboardBody
                    notices={
                      <TrialBannerView
                        trial={launch.trial ?? null}
                        planLink={<button type="button" onClick={() => openLink?.(`${appOrigin}/billing/plans`)} />}
                        onOpenHelp={openLink}
                      />
                    }
                    filters={
                      app && bigBang ? (
                        <PersonalCategoryFilter
                          value={launch.categoryId}
                          onChange={(category) =>
                            void act(() => refresh({ categoryId: category ?? undefined, page: 1 }))
                          }
                        />
                      ) : undefined
                    }
                    calendar={
                      <Calendar
                        dashboard
                        data={launch.schedule}
                        onOpenLink={openLink}
                        onCreate={app && canCompose ? () => void act(() => openEditor()) : undefined}
                        busy={busy}
                        selectedId={selected?.id}
                        onSelect={select}
                        onNavigate={(input) => void act(() => refresh(input))}
                        onSettings={canCompose ? () => followLink(slotsUrl) : undefined}
                      />
                    }>
                    <Tabs
                      value={activeDashboardTab}
                      onValueChange={(value) => {
                        const status = value === "past" ? "posted" : value;
                        void act(() => refresh({ status, page: 1 }));
                      }}>
                      <DashboardStatusTabs counts={launch.postCounts?.counts} disabled={busy} />
                      <TabsContent value={activeDashboardTab} className="mt-0">
                        {postsView}
                      </TabsContent>
                    </Tabs>
                  </PostsDashboardBody>
                )}
                {section === "accounts" && !workspaceId && (
                  <AccountsSection
                    platforms={connectionPlatforms}
                    showPicker={Boolean(
                      launch.canWrite && (noAccounts || showConnectOptions) && connectionPlatforms.length > 0,
                    )}
                    onConnect={connectPlatform}
                    onTogglePicker={
                      launch.canWrite && !noAccounts && accountSync.data && connectionPlatforms.length > 0
                        ? () => setShowConnectOptions((visible) => !visible)
                        : undefined
                    }
                    connectingPlatform={startingConnection}
                    loading={!accountSync.data && !accountSync.failed}
                    failed={Boolean(accountSync.failed)}
                    onRetry={() => void accountSync.refresh()}
                    empty={accounts.length === 0}
                    onOpenLink={openLink}>
                    {accounts.map((account) => (
                      <AccountCardView
                        key={account.accountId}
                        avatar={<AccountAvatarView src={account.profilePicture ?? null} platform={account.platform} />}
                        name={getAccountDisplayName({
                          ...account,
                          email: null,
                          platformAccountId: getPlatformName(account.platform),
                        })}
                        platform={account.platform}
                        credentialStatus={account.credentialStatus}
                        onOpenHelp={openLink}
                        actions={
                          launch.canWrite && (
                            <AccountCardActions
                              reconnect={() =>
                                openLink?.(`${appOrigin}${reconnectHref(account.accountId, "/accounts")}`)
                              }
                              disconnect={() =>
                                openLink?.(`${appOrigin}/accounts?disconnect=${encodeURIComponent(account.accountId)}`)
                              }
                            />
                          )
                        }
                      />
                    ))}
                  </AccountsSection>
                )}
              </>
            )}
          </>
        )}
        {(selected || chosenPosts.length > 0) && !editor ? (
          <aside className="sp-selection">
            <strong>
              {selected?.kind === "slot"
                ? t("selectedSlot", {
                    time:
                      locale === "en"
                        ? selected.localTime
                        : new Date(selected.at).toLocaleTimeString(locale, {
                            hour: "numeric",
                            minute: "2-digit",
                            timeZone: launch.schedule.timeZone,
                          }),
                    zone: launch.schedule.timeZone,
                  })
                : t("selectedPosts", { count: chosenPosts.length || 1 })}
            </strong>
            <div className="sp-actions">
              {selected?.postId ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!app || !canCompose || busy}
                  onClick={() => void act(() => openEditor(selected.postId!))}>
                  {t("editSelectedPost")}
                </Button>
              ) : null}
              {selected?.kind === "slot" && !selected.isPast ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="sp-primary"
                  disabled={!app || !canCompose || busy}
                  onClick={() => void act(() => openEditor(undefined, selected.at))}>
                  {t("draftForSlot")}
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                disabled={!app || busy}
                onClick={() =>
                  void act(async () => {
                    if (app)
                      await askChat(
                        app,
                        selected?.kind === "slot"
                          ? copy(
                              "Help me prepare a post for this selected slot. Propose content; do not schedule it yet.",
                            )
                          : copy(
                              "Help me plan these selected posts into available slots. Show the proposed times before scheduling.",
                            ),
                        selection,
                      );
                  })
                }>
                {t("askChatGpt")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSelected(null);
                  setChosenPosts([]);
                  if (app) void attachSelection(app, null).catch(() => {});
                }}>
                {t("clearSelection")}
              </Button>
            </div>
          </aside>
        ) : null}
      </div>
    </main>
  );
  return (
    <UiLocaleProvider locale={locale} messages={messages}>
      <QueryClientProvider client={client}>
        <ConfirmProvider>
          <SectionNavigation.Provider value={followLink}>
            <ScheduleCalendarProvider>{content}</ScheduleCalendarProvider>
          </SectionNavigation.Provider>
        </ConfirmProvider>
        <Toaster />
      </QueryClientProvider>
      <ConnectingAccountDialog platform={startingConnection} />
      {showOnboarding && onboarding && (
        <OnboardingDialog onClose={dismiss}>
          <OnboardingGuide
            trialDays={onboarding.trialDays}
            hasConnectedAccount={accounts.length > 0}
            hasAiConnection
            onSkip={dismiss}
            connectAccount={
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setResumeWelcome(true);
                    setShowConnectOptions(true);
                    setSection("accounts");
                    void accountSync.refresh();
                  }}>
                  {copy("Connect an account")}
                </Button>
              </div>
            }
            writeManually={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void act(() => openEditor())}>
                {copy("Write manually")}
              </Button>
            }
          />
          {notice && (
            <p role="alert" className="px-6 pb-5 text-sm text-destructive sm:px-10">
              {notice}
            </p>
          )}
        </OnboardingDialog>
      )}
    </UiLocaleProvider>
  );
}
