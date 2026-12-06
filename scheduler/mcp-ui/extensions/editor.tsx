import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { MAX_THREAD_SEGMENTS } from "@simple-post/sdk/validation";
import { ArrowLeft, Film, Settings } from "lucide-react";

import { localDateTime, scheduledInstant } from "@/lib/posting/local-date-time";

import { AccountRowPicker } from "../../components/account-row-picker";
import { ScheduleDateTimePicker } from "../../components/schedule-date-time-picker";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { UiCopy } from "../../components/ui-copy";
import { getAccountDisplayName } from "../../components/visual/platforms";
import { ComposerDestinationNotice, ComposerHeading, PostComposer } from "../../components/visual/post-composer";
import { PostContentFields } from "../../components/visual/post-content-fields";
import { RemoteTikTokCreatorRow, TikTokSettingsView } from "../../components/visual/tiktok-settings";
import { VideoPlacement } from "../../features/platform-options/video-placement";
import { PlatformPostPreview } from "../../features/platform-preview/platform-post-preview";
import { useUiTranslation } from "../../lib/i18n/client";
import { useUiCopy } from "../../lib/i18n/use-ui-copy";

import { AccountIdentity, platformName } from "./account-identity";
import { EditorMedia } from "./editor-media";
import { askChat, attachSelection, callTool, keepEditorHint, restoreEditorHint } from "./host";

import type { EditorContent, EditorData, Validation, WorkspaceData } from "./types";
import type { MessageKey, MessageValues } from "../../lib/i18n/translate";
import type { TikTokCreatorInfo } from "../../lib/tiktok/creator-info";
import type { PostingMode, ThreadSegment } from "../../types";
import type { App } from "@modelcontextprotocol/ext-apps";

const PostVideoEditor = lazy(() =>
  import("./video-editor").then(({ PostVideoEditor }) => ({ default: PostVideoEditor })),
);

function displayName(account: WorkspaceData["accounts"][number]) {
  return getAccountDisplayName({
    ...account,
    email: null,
    platformAccountId: platformName(account.platform),
  });
}

function fingerprint(value: unknown) {
  return JSON.stringify(value);
}
const proposalFieldLabels: Record<string, MessageKey> = {
  accountIds: "destinations",
  media: "attachments",
  thread: "threadReplies",
  accountOptions: "publishOptions",
  quotePostId: "quotedPost",
  plannedSchedule: "plannedPublishingTime",
};
const youtubeAudience = {
  private: "audiencePrivate",
  unlisted: "audienceUnlisted",
  public: "audiencePublic",
} satisfies Record<string, MessageKey>;

type EditorNotice = string | { key: MessageKey; values?: MessageValues };
class EditorNoticeError extends Error {
  constructor(readonly key: MessageKey) {
    super(key);
  }
}
function noticeFor(error: unknown): EditorNotice {
  if (error instanceof EditorNoticeError) return { key: error.key };
  return error instanceof Error ? error.message : String(error);
}
type Proposal = { patch: Partial<EditorContent>; explanation: string; revision: number };
export function mergeProposal(content: EditorContent, patch: Partial<EditorContent>): EditorContent {
  return {
    ...content,
    ...patch,
    accountOptions: {
      ...content.accountOptions,
      ...Object.fromEntries(
        Object.entries(patch.accountOptions ?? {}).map(([id, options]) => [
          id,
          { ...content.accountOptions[id], ...options },
        ]),
      ),
    },
    accountOverrides: {
      ...content.accountOverrides,
      ...Object.fromEntries(
        Object.entries(patch.accountOverrides ?? {}).map(([id, value]) => [
          id,
          { ...content.accountOverrides[id], ...value },
        ]),
      ),
    },
  };
}

export function Editor({
  initial,
  app,
  accounts,
  timeZone: preferenceTimeZone,
  proposedTime,
  incoming,
  canValidate,
  canWrite,
  imageFittingEnabled,
  videoEditorEnabled = false,
  startVideo = false,
  videoEditorUrl,
  onConnectAccount,
  onClose,
  onCommitted,
}: {
  initial: EditorData;
  app: App;
  accounts: WorkspaceData["accounts"];
  timeZone: string;
  proposedTime: string | null;
  incoming: Record<string, unknown> | null;
  canValidate: boolean;
  canWrite: boolean;
  imageFittingEnabled: boolean;
  videoEditorEnabled?: boolean;
  startVideo?: boolean;
  videoEditorUrl: string;
  onConnectAccount?: () => void;
  onClose: () => void;
  onCommitted: (editor: EditorData) => void;
}) {
  const { t, locale } = useUiTranslation();
  const { copy } = useUiCopy();
  const hint = restoreEditorHint();
  const recoverLocal = hint?.sessionId === initial.sessionId && hint.content;
  const [content, setContent] = useState<EditorContent>(() => {
    const base = recoverLocal ? (hint.content as EditorContent) : initial.content;
    return proposedTime && !base.plannedSchedule
      ? {
          ...base,
          plannedSchedule: {
            localTime: localDateTime(new Date(proposedTime), preferenceTimeZone),
            timeZone: preferenceTimeZone,
          },
        }
      : base;
  });
  const timeZone = content.plannedSchedule?.timeZone ?? preferenceTimeZone;
  const [session, setSession] = useState(initial);
  const [videoOpen, setVideoOpen] = useState(startVideo);
  const [activeAccount, setActiveAccount] = useState<string | null>(null);
  const [notice, setNotice] = useState<EditorNotice>(
    recoverLocal && hint.revision !== initial.revision ? { key: "editorConflictReopened" } : "",
  );
  const [conflicted, setConflicted] = useState(!!recoverLocal && hint.revision !== initial.revision);
  const conflictRef = useRef(conflicted);
  conflictRef.current = conflicted;
  const [working, setWorking] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [validation, setValidation] = useState<Validation | null>(null);
  const [localTime, setLocalTime] = useState(
    content.plannedSchedule?.localTime ??
      (proposedTime
        ? localDateTime(new Date(proposedTime), timeZone)
        : initial.scheduledFor
          ? localDateTime(new Date(initial.scheduledFor), timeZone)
          : ""),
  );
  const [imageFit, setImageFit] = useState<"crop" | "blur" | "">("");
  const [postingMode, setPostingMode] = useState<PostingMode>(() =>
    proposedTime || initial.content.plannedSchedule?.localTime || initial.status === "scheduled"
      ? "schedule"
      : initial.postId
        ? "draft"
        : "now",
  );
  const [committing, setCommitting] = useState(false);
  const [tiktokConsent, setTikTokConsent] = useState(false);
  const [review, setReview] = useState<"schedule" | "now" | null>(null);
  const [results, setResults] = useState<Record<string, unknown> | null>(null);
  const [contextActive, setContextActive] = useState(true);
  const deselectedOverrides = useRef<EditorContent["accountOverrides"]>({});
  const liveContent = useRef(content);
  const liveSession = useRef(session);
  const stored = useRef(fingerprint(initial.content));
  const queue = useRef<Promise<EditorData>>(Promise.resolve(initial));
  const mounted = useRef(true);
  liveContent.current = content;
  liveSession.current = session;
  const dirty = fingerprint(content) !== stored.current;
  const statusEditable =
    !["published", "pending", "failed"].includes(session.status ?? "new") &&
    !session.committing &&
    !conflicted &&
    canWrite;
  const proposal = session.proposal as Proposal | null;
  const variants = accounts.filter((account) => content.accountIds.includes(account.accountId));
  const previewAccounts = variants.map((account) => ({
    ...account,
    id: account.accountId,
    email: null,
    platformAccountId: platformName(account.platform),
    profilePicture: account.profilePicture ?? null,
  }));
  const tikTokAccounts = previewAccounts.filter((account) => account.platform === "tiktok");
  const tiktokConsentRequired = tikTokAccounts.length > 0 && postingMode !== "draft";
  const loadCreatorInfo = useCallback(
    async (accountId: string) => {
      const result = await callTool<{ creatorInfo: TikTokCreatorInfo }>(app, "get_tiktok_creator_info", { accountId });
      return result.creatorInfo;
    },
    [app],
  );
  const selectedAccount = variants.find((account) => account.accountId === activeAccount);
  const override = activeAccount ? content.accountOverrides[activeAccount] : undefined;
  const displayedMessage = override?.message ?? content.message;
  const displayedThread = override?.thread ?? content.thread;
  const displayedMedia = override?.media ?? content.media;
  const canMakeVideo =
    videoEditorEnabled &&
    statusEditable &&
    displayedMedia.length >= 2 &&
    displayedMedia.length <= 12 &&
    displayedMedia.every((item) => item.type === "image");

  function change(next: EditorContent) {
    const updated = localTime && !next.plannedSchedule ? { ...next, plannedSchedule: { localTime, timeZone } } : next;
    liveContent.current = updated;
    setContent(updated);
    if (next.plannedSchedule) setLocalTime(next.plannedSchedule.localTime);
    setValidation(null);
    setReview(null);
  }
  function changeVariant(value: Pick<Partial<EditorContent>, "message" | "media" | "thread">) {
    const current = liveContent.current;
    if (activeAccount) {
      change({
        ...current,
        accountOverrides: {
          ...current.accountOverrides,
          [activeAccount]: { ...current.accountOverrides[activeAccount], ...value },
        },
      });
    } else {
      change({ ...current, ...value });
    }
  }

  function updateThreadSegment(index: number, patch: Partial<ThreadSegment>) {
    const current = liveContent.current;
    const thread = (activeAccount && current.accountOverrides[activeAccount]?.thread) || current.thread;
    changeVariant({ thread: thread.map((segment, at) => (at === index ? { ...segment, ...patch } : segment)) });
  }

  async function importMedia(url: string, index?: number) {
    setWorking(true);
    try {
      const uploaded = await callTool<{
        url: string;
        type: "image" | "video";
        filename: string;
        size: number;
        mimeType: string;
      }>(app, "upload_media", { url });
      const current = liveContent.current;
      const variant = activeAccount ? current.accountOverrides[activeAccount] : undefined;
      const file = {
        id: crypto.randomUUID(),
        url: uploaded.url,
        type: uploaded.type,
        filename: uploaded.filename,
        size: uploaded.size,
        contentType: uploaded.mimeType,
      };
      if (index === undefined) {
        changeVariant({ media: [...(variant?.media ?? current.media), file] });
      } else {
        const segment = (variant?.thread ?? current.thread)[index];
        if (segment) updateThreadSegment(index, { media: [...(segment.media ?? []), file] });
      }
    } finally {
      if (mounted.current) setWorking(false);
    }
  }

  function updateSchedule(part: "date" | "time", value: string) {
    const current = liveContent.current;
    const [date, time] = (current.plannedSchedule?.localTime || localTime).split("T");
    const next = part === "date" ? value + "T" + (time || "00:00") : date && date + "T" + value;
    if (next) change({ ...current, plannedSchedule: { localTime: next, timeZone } });
  }

  const schedule = useMemo(() => {
    if (postingMode !== "schedule" || !localTime) return undefined;
    try {
      return { date: new Date(scheduledInstant(localTime, timeZone, copy)) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [copy, localTime, postingMode, timeZone]);
  const canSubmit =
    !working &&
    statusEditable &&
    canValidate &&
    content.accountIds.length > 0 &&
    (!tiktokConsentRequired || tiktokConsent) &&
    (postingMode !== "schedule" || Boolean(schedule?.date));
  const hasContent = Boolean(
    content.message.trim() ||
    content.media.length > 0 ||
    content.thread.length > 0 ||
    Object.keys(content.accountOverrides).length > 0 ||
    Object.keys(content.accountOptions).length > 0 ||
    content.quotePostId,
  );

  function closeEditor() {
    void act(async () => {
      if (canWrite && !conflicted) await flush();
      if (!dirty || (canWrite && !conflicted)) keepEditorHint({});
      void attachSelection(app, null).catch(() => {});
      onClose();
    });
  }

  const selection = useCallback(
    (editor = liveSession.current) => {
      const current = liveContent.current;
      const selected = activeAccount ? current.accountOverrides[activeAccount] : null;
      return {
        editorSessionId: editor.sessionId,
        postId: editor.postId,
        baseUpdatedAt: editor.baseUpdatedAt,
        expectedWorkingRevision: editor.revision,
        selectedAccountId: activeAccount,
        platform: selectedAccount?.platform ?? null,
        source: "working_copy",
        message: selected?.message ?? current.message,
        thread: selected?.thread ?? current.thread,
        media: (selected?.media ?? current.media).map(({ type, url }) => ({ type, url })),
        timeZone,
        proposedLocalTime: localTime || null,
        accountIds: current.accountIds,
      };
    },
    [activeAccount, selectedAccount?.platform, timeZone, localTime],
  );
  const flush = useCallback((): Promise<EditorData> => {
    const next = queue.current
      .catch(() => liveSession.current)
      .then(async () => {
        if (conflictRef.current) throw new EditorNoticeError("editorConflictSave");
        const snapshot = liveContent.current;
        if (fingerprint(snapshot) === stored.current) return liveSession.current;
        if (mounted.current) setSyncing(true);
        try {
          const editor = await callTool<EditorData>(app, "update_post_editor_session", {
            sessionId: liveSession.current.sessionId,
            expectedRevision: liveSession.current.revision,
            content: snapshot,
          });
          stored.current = fingerprint(snapshot);
          liveSession.current = editor;
          if (mounted.current) setSession(editor);
          keepEditorHint({ sessionId: editor.sessionId, content: liveContent.current, revision: editor.revision });
          return editor;
        } finally {
          if (mounted.current) setSyncing(false);
        }
      });
    queue.current = next;
    return next;
  }, [app]);
  async function act(action: () => Promise<void>) {
    setWorking(true);
    setNotice("");
    try {
      await action();
    } catch (error) {
      setNotice(noticeFor(error));
    } finally {
      if (mounted.current) setWorking(false);
    }
  }
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    keepEditorHint({
      sessionId: session.sessionId,
      content,
      revision: conflicted ? (hint?.revision ?? -1) : session.revision,
    });
    const timer = window.setTimeout(() => {
      if (statusEditable)
        void flush().catch((error: Error) => {
          if (mounted.current)
            setNotice(
              error instanceof EditorNoticeError
                ? noticeFor(error)
                : { key: "editorAutosaveFailed", values: { error: error.message } },
            );
        });
    }, 700);
    return () => window.clearTimeout(timer);
  }, [content, session.sessionId, session.revision, statusEditable, flush, conflicted, hint?.revision]);
  useEffect(() => {
    const onContext = (context: Record<string, unknown>) => {
      if (context["openai/modelContext"] === null) setContextActive(false);
    };
    app.addEventListener("hostcontextchanged", onContext);
    return () => app.removeEventListener("hostcontextchanged", onContext);
  }, [app]);
  useEffect(() => {
    if (!contextActive) return;
    const timer = window.setTimeout(() => {
      void flush()
        .then((editor) => attachSelection(app, selection(editor)))
        .catch((error: Error) => setNotice(noticeFor(error)));
    }, 850);
    return () => window.clearTimeout(timer);
  }, [content, contextActive, app, flush, selection]);
  useEffect(() => {
    if (!incoming || incoming.sessionId !== liveSession.current.sessionId) return;
    if (incoming.revision === liveSession.current.revision)
      setSession((current) => ({ ...current, proposal: incoming.proposal ?? null }));
  }, [incoming]);
  useEffect(() => {
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden" || syncing || working) return;
      void callTool<EditorData>(app, "read_post_editor_session", { sessionId: initial.sessionId })
        .then((next) => {
          if (cancelled) return;
          if (next.revision === liveSession.current.revision)
            setSession((current) => ({
              ...current,
              proposal: next.proposal,
              remotelyChanged: next.remotelyChanged,
              committing: next.committing,
              status: next.status,
            }));
          else if (fingerprint(liveContent.current) === stored.current) {
            liveSession.current = next;
            stored.current = fingerprint(next.content);
            setSession(next);
            setContent(next.content);
          } else {
            setConflicted(true);
            setNotice({ key: "editorConflictOtherView" });
          }
        })
        .catch(() => {
          /* Explicit refresh reports errors without interrupting typing. */
        });
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [app, initial.sessionId, syncing, working]);
  async function commit(mode: "draft" | "schedule" | "now") {
    setCommitting(true);
    try {
      const editor = await flush();
      const response = await callTool<{ editor: EditorData; outcome: Record<string, unknown> }>(
        app,
        "commit_post_editor_session",
        {
          sessionId: editor.sessionId,
          expectedRevision: editor.revision,
          mode,
          ...(mode === "schedule" ? { scheduledLocal: localTime, timeZone } : {}),
          ...(imageFit ? { imageFit } : {}),
        },
      );
      liveSession.current = response.editor;
      stored.current = fingerprint(response.editor.content);
      setContent(response.editor.content);
      setSession(response.editor);
      setResults(response.outcome);
      setReview(null);
      setValidation(null);
      keepEditorHint({ sessionId: response.editor.sessionId, revision: response.editor.revision });
      setNotice({
        key:
          mode === "draft"
            ? "editorDraftSaved"
            : mode === "schedule"
              ? "editorScheduled"
              : response.editor.status === "published"
                ? "editorAllPublished"
                : "editorSomeFailed",
      });
      onCommitted(response.editor);
    } finally {
      if (mounted.current) setCommitting(false);
    }
  }
  const options = activeAccount ? (content.accountOptions[activeAccount] ?? {}) : {};
  function option(name: string, value: unknown) {
    if (activeAccount)
      change({
        ...content,
        accountOptions: { ...content.accountOptions, [activeAccount]: { ...options, [name]: value } },
      });
  }
  if (videoOpen && canMakeVideo) {
    return (
      <Suspense fallback={<p role="status">{copy("Opening video editor…")}</p>}>
        <PostVideoEditor
          app={app}
          photos={displayedMedia}
          sessionId={session.sessionId}
          webUrl={videoEditorUrl}
          onClose={() => setVideoOpen(false)}
          onSave={(video) => {
            changeVariant({ media: [video] });
            setVideoOpen(false);
          }}
        />
      </Suspense>
    );
  }
  return (
    <section className="simplepost-visual space-y-4 py-6" aria-label={t("postEditor")}>
      <header className="mb-6 flex items-center justify-between gap-3">
        <ComposerHeading edit={Boolean(session.postId)} />
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {syncing
            ? t("keepingCopy")
            : dirty
              ? t("unsavedChanges")
              : session.status === "new"
                ? t("copySavedDraftNot")
                : t("workingCopySaved")}
        </span>
      </header>
      {canMakeVideo && (
        <div>
          <Button type="button" variant="outline" size="sm" disabled={working} onClick={() => setVideoOpen(true)}>
            <Film size={14} /> {copy("Create video")}
          </Button>
        </div>
      )}
      {videoEditorEnabled && videoOpen && !canMakeVideo && (
        <p role="status">{copy("Add at least two photos to an editable draft to make a video.")}</p>
      )}
      {notice ? (
        <div role="status" className="sp-notice">
          {typeof notice === "string" ? notice : t(notice.key, notice.values)}
        </div>
      ) : null}
      {conflicted ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            const blob = new Blob([JSON.stringify(content, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = "simplepost-working-copy.json";
            link.click();
            URL.revokeObjectURL(url);
          }}>
          {t("downloadLocalEdits")}
        </Button>
      ) : null}
      {canValidate ? null : <div className="sp-notice">{t("editorValidationPermission")}</div>}
      {session.committing ? (
        <div className="sp-notice" role="alert">
          {t("editorCommitBusy")}
        </div>
      ) : null}
      {session.remotelyChanged ? (
        <div className="sp-notice" role="alert">
          {t("editorRemoteChanged")}
        </div>
      ) : null}
      {proposal ? (
        <section className="sp-proposal">
          <h2>{t("proposedChanges")}</h2>
          <p>{proposal.explanation}</p>
          <details open>
            <summary>{t("reviewChanges")}</summary>
            {proposal.patch.message === undefined ? null : (
              <div className="sp-diff">
                <div>
                  <strong>{t("currentShared")}</strong>
                  <pre dir="auto">{content.message}</pre>
                </div>
                <div>
                  <strong>{t("proposedShared")}</strong>
                  <pre dir="auto">{proposal.patch.message}</pre>
                </div>
              </div>
            )}
            {Object.entries(proposal.patch.accountOverrides ?? {}).map(([id, proposed]) => (
              <div className="sp-diff" key={id}>
                <div>
                  <strong>
                    {t("currentDestination", {
                      destination:
                        platformName(accounts.find((a) => a.accountId === id)?.platform ?? "") || t("destination"),
                    })}
                  </strong>
                  <pre dir="auto">
                    {content.accountOverrides[id]?.message ?? content.message}
                    {(content.accountOverrides[id]?.thread ?? content.thread)
                      .map((part) => `\n\n${part.message}`)
                      .join("")}
                  </pre>
                </div>
                <div>
                  <strong>{t("proposed")}</strong>
                  <pre dir="auto">
                    {proposed.message ?? content.accountOverrides[id]?.message ?? content.message}
                    {(proposed.thread ?? content.accountOverrides[id]?.thread ?? content.thread)
                      .map((part) => `\n\n${part.message}`)
                      .join("")}
                  </pre>
                </div>
              </div>
            ))}
            {Object.keys(proposal.patch).some((key) => !["message", "accountOverrides"].includes(key)) ? (
              <p>
                {t("proposalOtherChanges", {
                  fields: new Intl.ListFormat(locale).format(
                    Object.keys(proposal.patch)
                      .filter((key) => Object.hasOwn(proposalFieldLabels, key))
                      .map((key) => t(proposalFieldLabels[key])),
                  ),
                })}
              </p>
            ) : null}
          </details>
          <Button
            size="sm"
            disabled={working || !statusEditable || dirty || proposal.revision !== session.revision}
            variant="default"
            onClick={() => change(mergeProposal(content, proposal.patch))}>
            {t("applyToCopy")}
          </Button>
          <span>{t("applyDoesNotPublish")}</span>
        </section>
      ) : null}
      <PostComposer
        postingMode={postingMode}
        onPostingModeChange={(mode) => {
          setPostingMode(mode);
          setTikTokConsent(false);
          setReview(null);
        }}
        onCancel={closeEditor}
        cancelDisabled={working}
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) return;
          if (postingMode === "draft") void act(() => commit("draft"));
          else setReview(postingMode);
        }}
        disabled={!canSubmit}
        submitting={committing}
        submitLabel={session.status === "scheduled" ? t("moveToDrafts") : undefined}
        clearEnabled={statusEditable && !working && hasContent}
        onClear={() => {
          setActiveAccount(null);
          change({
            ...content,
            message: "",
            media: [],
            thread: [],
            accountOverrides: {},
            accountOptions: {},
            quotePostId: null,
          });
          deselectedOverrides.current = {};
        }}
        destinations={
          <>
            <AccountRowPicker
              selectedIds={content.accountIds}
              onToggle={(id) => {
                const current = liveContent.current;
                const selected = current.accountIds.includes(id);
                if (selected) {
                  if (current.accountOverrides[id]) deselectedOverrides.current[id] = current.accountOverrides[id];
                  else delete deselectedOverrides.current[id];
                }
                const accountIds = selected
                  ? current.accountIds.filter((value) => value !== id)
                  : [...current.accountIds, id];
                const accountOverrides = Object.fromEntries(
                  Object.entries(current.accountOverrides).filter(([key]) => accountIds.includes(key)),
                );
                if (!selected && deselectedOverrides.current[id])
                  accountOverrides[id] = deselectedOverrides.current[id];
                change({ ...current, accountIds, accountOverrides });
                setTikTokConsent(false);
                if (selected && activeAccount === id) setActiveAccount(null);
                setContextActive(true);
              }}
              items={accounts.map((account) => ({
                id: account.accountId,
                platform: account.platform,
                label: displayName(account),
                accessibleLabel: platformName(account.platform) + ": " + displayName(account),
                avatar: <AccountIdentity account={account} />,
                disabled: !statusEditable || working,
                action: (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-5 w-5"
                    disabled={!statusEditable || working}
                    aria-label={copy("Settings for {{platform}}: {{account}}", {
                      platform: platformName(account.platform),
                      account: displayName(account),
                    })}
                    onClick={() => {
                      setActiveAccount(account.accountId);
                      setContextActive(true);
                    }}>
                    <Settings className="h-3 w-3" />
                  </Button>
                ),
              }))}
            />
            {onConnectAccount && (
              <Button type="button" className="mt-3" size="sm" disabled={working} onClick={onConnectAccount}>
                {copy("Connect an account")}
              </Button>
            )}
          </>
        }
        quote={content.quotePostId && <p className="text-sm text-muted-foreground">{t("quotedPost")}</p>}
        content={
          <fieldset disabled={!statusEditable || working} className="min-w-0 space-y-4">
            {selectedAccount && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setActiveAccount(null)}>
                  <ArrowLeft className="size-3.5" /> {t("sharedContent")}
                </Button>
                {override && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      change({
                        ...content,
                        accountOverrides: Object.fromEntries(
                          Object.entries(content.accountOverrides).filter(([id]) => id !== activeAccount),
                        ),
                      })
                    }>
                    {t("useShared")}
                  </Button>
                )}
              </div>
            )}
            <PostContentFields
              id="sp-post-text"
              message={displayedMessage}
              onMessageChange={(message) => changeVariant({ message })}
              onFocus={() => setContextActive(true)}
              maxTextLength={100_000}
              media={
                <EditorMedia
                  key={activeAccount ?? "shared"}
                  media={displayedMedia}
                  onImport={(url) => importMedia(url)}
                  onChange={(media) => changeVariant({ media })}
                />
              }
              thread={{
                thread: displayedThread,
                onAdd: () => changeVariant({ thread: [...displayedThread, { message: "" }] }),
                onRemove: (index) => changeVariant({ thread: displayedThread.filter((_, i) => i !== index) }),
                onMessageChange: (index, message) => updateThreadSegment(index, { message }),
                maxThreadSegments: MAX_THREAD_SEGMENTS + 1,
                renderMedia: (index) => (
                  <EditorMedia
                    key={activeAccount ?? "shared"}
                    media={displayedThread[index].media ?? []}
                    onImport={(url) => importMedia(url, index)}
                    onChange={(media) => updateThreadSegment(index, { media })}
                  />
                ),
              }}
            />
            {selectedAccount ? (
              <details className="sp-options">
                <summary>{t("platformOptions", { platform: platformName(selectedAccount.platform) })}</summary>
                {["youtube", "pinterest", "tiktok", "forem"].includes(selectedAccount.platform) ? (
                  <label>
                    {t("title")}
                    <Input
                      value={typeof options.title === "string" ? options.title : ""}
                      onChange={(event) => option("title", event.target.value)}
                    />
                  </label>
                ) : null}
                {selectedAccount.platform === "youtube" ? (
                  <>
                    <label>
                      {t("audience")}
                      <select
                        value={String(options.privacyStatus ?? "private")}
                        onChange={(event) => option("privacyStatus", event.target.value)}>
                        {Object.entries(youtubeAudience).map(([value, key]) => (
                          <option key={value} value={value}>
                            {t(key)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={options.selfDeclaredMadeForKids === true}
                        onChange={(event) => option("selfDeclaredMadeForKids", event.target.checked)}
                      />

                      {t("madeForKids")}
                    </label>
                  </>
                ) : null}
                {selectedAccount.platform === "linkedin" ? (
                  <label>
                    {t("audience")}
                    <select
                      value={String(options.visibility ?? "PUBLIC")}
                      onChange={(event) => option("visibility", event.target.value)}>
                      <option value="PUBLIC">{t("audiencePublic")}</option>
                      <option value="CONNECTIONS">{t("audienceConnections")}</option>
                    </select>
                  </label>
                ) : null}
                {selectedAccount.platform === "tiktok" ? (
                  <>
                    <label>
                      {t("postingDestination")}
                      <select
                        value={String(options.publishMode ?? "public")}
                        onChange={(event) => {
                          setTikTokConsent(false);
                          option("publishMode", event.target.value);
                        }}>
                        <option value="public">{t("publishDirectly")}</option>
                        <option value="draft">{t("tiktokInbox")}</option>
                      </select>
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={options.autoAddMusic !== false}
                        onChange={(event) => option("autoAddMusic", event.target.checked)}
                      />

                      {t("addMusic")}
                    </label>
                  </>
                ) : null}
                {selectedAccount.platform === "pinterest" ? (
                  <>
                    <label>
                      {t("boardId")}
                      <Input
                        value={String(options.boardId ?? "")}
                        onChange={(event) => option("boardId", event.target.value)}
                      />
                    </label>
                    <label>
                      {t("destinationLink")}
                      <Input
                        type="url"
                        value={String(options.link ?? "")}
                        onChange={(event) => option("link", event.target.value)}
                      />
                    </label>
                  </>
                ) : null}
                {selectedAccount.platform === "telegram" ? (
                  <label>
                    {t("textFormat")}
                    <select
                      value={String(options.parseMode ?? "HTML")}
                      onChange={(event) => option("parseMode", event.target.value)}>
                      {["HTML", "Markdown", "MarkdownV2"].map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </details>
            ) : null}
          </fieldset>
        }
        mediaOptions={
          <VideoPlacement
            accounts={previewAccounts}
            media={content.media}
            overrides={content.accountOverrides}
            options={content.accountOptions}
            onChange={(accountOptions) => change({ ...liveContent.current, accountOptions })}
            disabled={working || !statusEditable}
          />
        }
        schedule={
          <div className="space-y-2">
            <ScheduleDateTimePicker
              timeZone={timeZone}
              scheduledDate={localTime.split("T")[0]}
              scheduledTime={localTime.split("T")[1] ?? ""}
              onScheduledDateChange={(date) => updateSchedule("date", date)}
              onScheduledTimeChange={(time) => updateSchedule("time", time)}
            />
            {schedule?.error && (
              <p role="alert" className="text-sm text-destructive">
                {schedule.error}
              </p>
            )}
          </div>
        }
        platformOptions={
          <>
            <fieldset disabled={working || !statusEditable} className="min-w-0">
              <TikTokSettingsView
                accounts={tikTokAccounts}
                accountOptions={content.accountOptions}
                onAccountOptionsChange={(accountOptions) => change({ ...liveContent.current, accountOptions })}
                renderCreatorRow={(row) => <RemoteTikTokCreatorRow {...row} loadCreatorInfo={loadCreatorInfo} />}
                shouldApplyInteractionDefaults={() => !initial.postId}
                consent={
                  tiktokConsentRequired
                    ? {
                        id: "sp-tiktok-consent",
                        checked: tiktokConsent,
                        onCheckedChange: setTikTokConsent,
                      }
                    : undefined
                }
              />
            </fieldset>
            <details className="text-sm text-muted-foreground">
              <summary className="cursor-pointer rounded-sm">
                <UiCopy
                  source="<part1></part1>AI agent instructions <part2></part2>"
                  components={{ part1: <span />, part2: <span /> }}
                />
              </summary>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={working || !statusEditable || !canValidate || content.accountIds.length === 0}
                  onClick={() =>
                    void act(async () => {
                      const next = await flush();
                      setValidation(
                        await callTool<Validation>(app, "validate_post_editor_session", {
                          sessionId: next.sessionId,
                          expectedRevision: next.revision,
                          ...(imageFit ? { imageFit } : {}),
                        }),
                      );
                    })
                  }>
                  {t("checkRules")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={working || !statusEditable}
                  onClick={() =>
                    void act(async () => {
                      const next = await flush();
                      setContextActive(true);
                      await askChat(
                        app,
                        selectedAccount?.platform
                          ? copy(
                              "Propose a shorter {{platform}} version. Preserve other variants, media and publishing time. Use propose_post_edit for this editor.",
                              { platform: selectedAccount.platform },
                            )
                          : copy(
                              "Propose a shorter shared version. Preserve other variants, media and publishing time. Use propose_post_edit for this editor.",
                            ),
                        selection(next),
                      );
                    })
                  }>
                  {t("askShorten")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={working || !statusEditable}
                  onClick={() =>
                    void act(async () => {
                      const next = await flush();
                      setContextActive(true);
                      await askChat(
                        app,
                        copy(
                          "Propose writing tailored to each selected destination. Keep one SimplePost post and preserve media. Do not publish or schedule.",
                        ),
                        selection(next),
                      );
                    })
                  }>
                  {t("askPlatformVersions")}
                </Button>
              </div>
            </details>
          </>
        }
        feedback={
          <>
            {content.accountIds.length === 0 && <ComposerDestinationNotice />}
            {validation && (
              <section className="sp-validation" aria-live="polite">
                <h2>{validation.summary.isValid ? t("readyToPublish") : t("changesBeforePublish")}</h2>
                {validation.accounts.flatMap((account) =>
                  [
                    ...account.errors.map((item) => ({ ...item, tone: "error" })),
                    ...account.warnings.map((item) => ({ ...item, tone: "warning" })),
                  ].map((item, index) => (
                    <p key={account.accountId + ":" + index} className={item.tone}>
                      {accounts.find((a) => a.accountId === account.accountId)?.platform}: {item.message}
                    </p>
                  )),
                )}
              </section>
            )}
          </>
        }
        preview={
          <PlatformPostPreview
            selectedAccounts={previewAccounts}
            message={content.message}
            media={content.media}
            accountOptions={content.accountOptions}
            accountOverrides={content.accountOverrides}
            thread={content.thread}
            previewDate={schedule?.date}
            byAccount
            activeAccountId={activeAccount ?? undefined}
            onAccountChange={(id) => {
              if (activeAccount) setActiveAccount(id);
            }}
          />
        }
      />
      {results && Array.isArray(results.postingResults) ? (
        <section className="sp-validation">
          <h2>{t("publishingResults")}</h2>
          {results.postingResults.map(
            (result: {
              accountId: string;
              platform: string;
              success: boolean;
              message?: string;
              error?: string;
              postUrl?: string;
            }) => (
              <p key={result.accountId}>
                {result.platform}:{" "}
                {result.success ? t("postPublished") : (result.message ?? result.error ?? t("postFailed"))}
                {result.postUrl ? (
                  <Button variant="outline" size="sm" onClick={() => void app.openLink({ url: result.postUrl! })}>
                    {t("openPublished")}
                  </Button>
                ) : null}
              </p>
            ),
          )}
        </section>
      ) : null}
      {imageFittingEnabled ? (
        <label>
          {t("imageFitting")}
          <select
            value={imageFit}
            disabled={working || !statusEditable}
            onChange={(event) => {
              setImageFit(event.target.value as "crop" | "blur" | "");
              setValidation(null);
              setReview(null);
            }}>
            <option value="">{t("imageOriginal")}</option>
            <option value="crop">{t("imageCrop")}</option>
            <option value="blur">{t("imageBlur")}</option>
          </select>
        </label>
      ) : null}

      <Dialog
        open={Boolean(review)}
        onOpenChange={(open) => {
          if (!open && !working) setReview(null);
        }}>
        {review && (
          <DialogContent showCloseButton={!working}>
            <DialogHeader>
              <DialogTitle>
                {review === "schedule" && schedule?.date
                  ? t("scheduleReview", {
                      date: new Intl.DateTimeFormat(locale, {
                        timeZone,
                        dateStyle: "medium",
                        timeStyle: "short",
                      }).format(schedule.date),
                      zone: timeZone,
                    })
                  : t("postNow")}
              </DialogTitle>
              <DialogDescription>
                {t("publishReviewIntro", {
                  destinations: new Intl.ListFormat(locale).format(
                    variants.map(
                      (account) =>
                        platformName(account.platform) +
                        " (" +
                        (account.displayName ?? account.username ?? t("user")) +
                        ")",
                    ),
                  ),
                })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" size="sm" disabled={working} onClick={() => setReview(null)}>
                {t("keepEditing")}
              </Button>
              <Button size="sm" disabled={!canSubmit} onClick={() => void act(() => commit(review))}>
                {review === "schedule" ? t("confirmSchedule") : t("confirmPublishNow")}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
