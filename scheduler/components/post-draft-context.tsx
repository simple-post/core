"use client";

import type React from "react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { useSession } from "@/lib/auth/auth-client";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { LinkUtmDraft } from "@/lib/link-utm/schema";
import { linkUtmDraftFromStored } from "@/lib/link-utm/schema";
import { previewId } from "@/lib/preview/recovery";
import type { AccountOptionsMap, MediaFile, PostingMode, ThreadSegment } from "@/types";

export interface DraftAccountOverride {
  enabled: boolean;
  message: string;
  media: MediaFile[];
  /** Absent means this account uses the common thread; [] means it publishes no follow-ups. */
  thread?: ThreadSegment[];
}

export type DraftAccountOverridesMap = Record<string, DraftAccountOverride>;

export interface DraftRepostSettings {
  enabled: boolean;
  delayHours: number;
}

export interface DraftFirstCommentSettings {
  enabled: boolean;
  text: string;
  delayMinutes: number;
}

/** Team workspace planning fields. Personal drafts leave this null. */
export interface WorkspacePlanning {
  categoryId?: string | null;
  mode?: PostingMode;
  /** Undefined means the current member, the default for a new post. */
  ownerId?: string | null;
  /** Local "YYYY-MM-DDTHH:mm", or empty for no deadline. */
  dueAt: string;
  /** The saved revision an edit started from, so concurrent changes are reported. */
  baseRevision?: number;
}

export interface PostDraftState {
  /** Keep the version loaded with the draft across background refetches and customize pages. */
  expectedUpdatedAt?: string;
  preview?: { id: string; platform: string };
  message: string;
  media: MediaFile[];
  selectedAccountIds: string[];
  postingMode: PostingMode;
  scheduledDate: string;
  scheduledTime: string;
  accountOptions: AccountOptionsMap;
  accountOverrides: DraftAccountOverridesMap;
  repostSettings: DraftRepostSettings;
  linkUtm: LinkUtmDraft;
  firstComment: DraftFirstCommentSettings;
  thread: ThreadSegment[];
  quotePostId: string | null;
  planning?: WorkspacePlanning | null;
}

type ImportedDraft = Pick<
  PostDraftState,
  "message" | "media" | "selectedAccountIds" | "postingMode" | "scheduledDate" | "scheduledTime"
>;
interface PostDraftContextValue extends PostDraftState {
  /** The team workspace this draft belongs to, or null for Personal. */
  workspaceId: string | null;
  hasDraftContent: boolean;
  /** An existing post differs from its last saved version. New posts are kept in the browser instead. */
  isDirty: boolean;
  /** The current content was saved, so leaving loses nothing. */
  markSaved: () => void;
  /** True once the draft has been loaded from localStorage; writes before that are dropped. */
  isHydrated: boolean;
  storageError: string | null;
  setMessage: (value: string) => void;
  setMedia: (value: MediaFile[]) => void;
  setSelectedAccountIds: (value: string[]) => void;
  applyDefaultAccountIds: (value: string[]) => void;
  setPostingMode: (value: PostingMode) => void;
  setScheduledDate: (value: string) => void;
  setScheduledTime: (value: string) => void;
  setAccountOptions: (value: AccountOptionsMap) => void;
  setAccountOverrides: (value: DraftAccountOverridesMap) => void;
  setRepostSettings: (value: DraftRepostSettings) => void;
  setLinkUtm: (value: LinkUtmDraft) => void;
  setFirstComment: (value: DraftFirstCommentSettings) => void;
  updateAccountOverride: (accountId: string, updates: Partial<DraftAccountOverride>) => void;
  setAccountOverrideEnabled: (accountId: string, enabled: boolean) => void;
  setAccountOverrideMessage: (accountId: string, message: string) => void;
  setAccountOverrideMedia: (accountId: string, media: MediaFile[]) => void;
  setAccountOverrideThread: (accountId: string, thread: ThreadSegment[] | undefined) => void;
  setThread: (value: ThreadSegment[]) => void;
  setSplitReplies: (value: ThreadSegment[]) => void;
  setQuotePostId: (value: string | null) => void;
  setPlanning: (value: WorkspacePlanning) => void;
  addThreadSegment: () => void;
  removeThreadSegment: (index: number) => void;
  updateThreadSegmentMessage: (index: number, message: string) => void;
  updateThreadSegmentMedia: (index: number, media: MediaFile[]) => void;
  resetDraft: () => void;
  applyPreview: (id: string, platform: string, message: string, thread: string[]) => boolean;
  importDraft: (fields: ImportedDraft) => void;
  saveRecoveryDraft: (returnTo: string, accountIds: string[]) => boolean;
  clearRecoveryDraft: () => void;
}

export const DEFAULT_DRAFT: PostDraftState = {
  message: "",
  media: [],
  selectedAccountIds: [],
  postingMode: "now",
  scheduledDate: "",
  scheduledTime: "",
  accountOptions: {},
  accountOverrides: {},
  repostSettings: {
    enabled: false,
    delayHours: 12,
  },
  linkUtm: null,
  firstComment: {
    enabled: false,
    text: "",
    delayMinutes: 0,
  },
  thread: [],
  quotePostId: null,
  planning: null,
};

const DRAFT_STORAGE_KEY_PREFIX = "simplepost:create-post-draft:v1";
const DRAFT_STORAGE_VERSION = 1;

interface StoredPostDraft {
  version: number;
  updatedAt: string;
  draft: PostDraftState;
}

const PostDraftContext = createContext<PostDraftContextValue | null>(null);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPostingMode(value: unknown): value is PostingMode {
  return value === "now" || value === "schedule" || value === "draft";
}

function normalizeMedia(value: unknown): MediaFile[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item): MediaFile | null => {
      if (!isRecord(item)) {
        return null;
      }

      const { id, url, thumbnailUrl, altText, title, type, contentType, filename, size, durationSec } = item;
      if (
        typeof id !== "string" ||
        typeof url !== "string" ||
        (type !== "image" && type !== "video" && type !== "document") ||
        typeof filename !== "string" ||
        typeof size !== "number"
      ) {
        return null;
      }

      return {
        id,
        url,
        thumbnailUrl: typeof thumbnailUrl === "string" ? thumbnailUrl : undefined,
        altText: typeof altText === "string" ? altText : undefined,
        title: typeof title === "string" ? title : undefined,
        type,
        contentType: typeof contentType === "string" ? contentType : undefined,
        filename,
        size,
        durationSec: typeof durationSec === "number" ? durationSec : undefined,
      };
    })
    .filter((item): item is MediaFile => item !== null);
}

function normalizeThread(value: unknown): ThreadSegment[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item): ThreadSegment | null => {
      if (!isRecord(item)) {
        return null;
      }

      const segment: ThreadSegment = {
        message: typeof item.message === "string" ? item.message : "",
      };
      const media = normalizeMedia(item.media);
      if (media.length > 0) {
        segment.media = media;
      }
      return segment;
    })
    .filter((item): item is ThreadSegment => item !== null);
}

function normalizeAccountOverrides(value: unknown): DraftAccountOverridesMap {
  if (!isRecord(value)) {
    return {};
  }

  return Object.entries(value).reduce<DraftAccountOverridesMap>((acc, [accountId, override]) => {
    if (!isRecord(override)) {
      return acc;
    }

    acc[accountId] = {
      enabled: override.enabled === true,
      message: typeof override.message === "string" ? override.message : "",
      media: normalizeMedia(override.media),
      ...(Array.isArray(override.thread) ? { thread: normalizeThread(override.thread) } : {}),
    };
    return acc;
  }, {});
}

function normalizeRepostSettings(value: unknown): DraftRepostSettings {
  if (!isRecord(value)) {
    return DEFAULT_DRAFT.repostSettings;
  }

  return {
    enabled: value.enabled === true,
    delayHours:
      typeof value.delayHours === "number" && Number.isFinite(value.delayHours) && value.delayHours > 0
        ? value.delayHours
        : DEFAULT_DRAFT.repostSettings.delayHours,
  };
}

function normalizeFirstCommentSettings(value: unknown): DraftFirstCommentSettings {
  if (!isRecord(value)) {
    return DEFAULT_DRAFT.firstComment;
  }

  return {
    enabled: value.enabled === true,
    text: typeof value.text === "string" ? value.text : DEFAULT_DRAFT.firstComment.text,
    delayMinutes:
      typeof value.delayMinutes === "number" && Number.isFinite(value.delayMinutes) && value.delayMinutes >= 0
        ? Math.min(24 * 60 * 7, Math.round(value.delayMinutes))
        : DEFAULT_DRAFT.firstComment.delayMinutes,
  };
}

function normalizeStoredDraft(value: unknown): PostDraftState | null {
  const candidate = isRecord(value) && isRecord(value.draft) ? value.draft : value;
  if (!isRecord(candidate)) {
    return null;
  }

  return {
    expectedUpdatedAt: typeof candidate.expectedUpdatedAt === "string" ? candidate.expectedUpdatedAt : undefined,
    preview:
      isRecord(candidate.preview) &&
      typeof candidate.preview.id === "string" &&
      previewId(candidate.preview.id) &&
      typeof candidate.preview.platform === "string"
        ? { id: candidate.preview.id, platform: candidate.preview.platform }
        : undefined,
    message: typeof candidate.message === "string" ? candidate.message : DEFAULT_DRAFT.message,
    media: normalizeMedia(candidate.media),
    selectedAccountIds: Array.isArray(candidate.selectedAccountIds)
      ? candidate.selectedAccountIds.filter((id): id is string => typeof id === "string")
      : DEFAULT_DRAFT.selectedAccountIds,
    postingMode: isPostingMode(candidate.postingMode) ? candidate.postingMode : DEFAULT_DRAFT.postingMode,
    scheduledDate: typeof candidate.scheduledDate === "string" ? candidate.scheduledDate : DEFAULT_DRAFT.scheduledDate,
    scheduledTime: typeof candidate.scheduledTime === "string" ? candidate.scheduledTime : DEFAULT_DRAFT.scheduledTime,
    accountOptions: isRecord(candidate.accountOptions) ? (candidate.accountOptions as AccountOptionsMap) : {},
    accountOverrides: normalizeAccountOverrides(candidate.accountOverrides),
    repostSettings: normalizeRepostSettings(candidate.repostSettings),
    linkUtm: linkUtmDraftFromStored(
      candidate.linkUtm && typeof candidate.linkUtm === "object" ? (candidate.linkUtm as Record<string, string>) : null,
    ),
    firstComment: normalizeFirstCommentSettings(candidate.firstComment),
    thread: normalizeThread(candidate.thread),
    quotePostId: typeof candidate.quotePostId === "string" ? candidate.quotePostId : null,
    planning: normalizePlanning(candidate.planning),
  };
}

function normalizePlanning(value: unknown): WorkspacePlanning | null {
  if (!isRecord(value)) return null;
  return {
    ...(isPostingMode(value.mode)
      ? { mode: value.mode }
      : typeof value.timed === "boolean"
        ? { mode: value.timed ? ("schedule" as const) : ("draft" as const) }
        : {}),
    ...(typeof value.categoryId === "string" || value.categoryId === null ? { categoryId: value.categoryId } : {}),
    ...(typeof value.ownerId === "string" || value.ownerId === null ? { ownerId: value.ownerId } : {}),
    dueAt: typeof value.dueAt === "string" ? value.dueAt : "",
    ...(typeof value.baseRevision === "number" ? { baseRevision: value.baseRevision } : {}),
  };
}

function hasPersistableDraft(draft: PostDraftState, defaultAccountIds?: string[] | null) {
  return (
    draft.message.length > 0 ||
    draft.media.length > 0 ||
    (draft.selectedAccountIds !== defaultAccountIds && draft.selectedAccountIds.length > 0) ||
    draft.postingMode !== DEFAULT_DRAFT.postingMode ||
    draft.scheduledDate.length > 0 ||
    draft.scheduledTime.length > 0 ||
    Object.keys(draft.accountOptions).length > 0 ||
    Object.keys(draft.accountOverrides).length > 0 ||
    draft.firstComment.enabled ||
    draft.firstComment.text.length > 0 ||
    draft.thread.length > 0 ||
    draft.quotePostId !== null ||
    draft.planning?.mode === "schedule" ||
    draft.planning?.mode === "now" ||
    !!draft.planning?.categoryId ||
    !!draft.planning?.dueAt ||
    draft.planning?.ownerId !== undefined
  );
}

function createStoredDraft(draft: PostDraftState): StoredPostDraft {
  return {
    version: DRAFT_STORAGE_VERSION,
    updatedAt: new Date().toISOString(),
    draft,
  };
}

function getStorageErrorMessage(error: unknown) {
  if (
    typeof DOMException !== "undefined" &&
    error instanceof DOMException &&
    (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED")
  ) {
    return "Draft could not be saved because browser storage is full.";
  }

  return "Draft could not be saved in this browser.";
}

function storageErrorCopy(message: string | null, copy: SourceCopy): string | null {
  switch (message) {
    case "Draft could not be saved because browser storage is full.": {
      return copy("Draft could not be saved because browser storage is full.");
    }
    case "Draft could not be saved in this browser.": {
      return copy("Draft could not be saved in this browser.");
    }
    case "Draft could not be loaded from this browser.": {
      return copy("Draft could not be loaded from this browser.");
    }
    case "Draft could not be restored from this browser.": {
      return copy("Draft could not be restored from this browser.");
    }
    default: {
      return message;
    }
  }
}

/** What the user would lose. Empty option objects and unused account versions are not edits. */
function draftFingerprint(draft: PostDraftState): string {
  const { ownerId, dueAt, categoryId, mode } = draft.planning ?? {};
  return JSON.stringify([
    draft.message,
    draft.media,
    draft.thread,
    draft.selectedAccountIds,
    draft.postingMode,
    draft.scheduledDate,
    draft.scheduledTime,
    draft.repostSettings,
    draft.linkUtm ?? null,
    draft.firstComment ?? DEFAULT_DRAFT.firstComment,
    draft.quotePostId ?? null,
    [ownerId, dueAt, categoryId, mode],
    Object.entries(draft.accountOptions).filter(([, options]) => Object.keys(options ?? {}).length > 0),
    Object.entries(draft.accountOverrides).filter(([, override]) => override.enabled),
  ]);
}

/**
 * Holds the composer's draft across the composer and its per-account pages.
 *
 * Without `initialDraft` this is the new-post draft, persisted per user (and
 * per team workspace) in localStorage. With it, the draft is an in-memory copy
 * of an existing post being edited or duplicated, so it never touches the
 * new-post draft.
 */
export function PostDraftProvider({
  children,
  initialDraft,
  workspaceId = null,
}: {
  children: React.ReactNode;
  initialDraft?: PostDraftState;
  workspaceId?: string | null;
}) {
  const { copy } = useUiCopy();
  const { data: session } = useSession();
  const storageKey =
    !initialDraft && session?.user?.id
      ? `${DRAFT_STORAGE_KEY_PREFIX}:${session.user.id}${workspaceId ? `:workspace:${workspaceId}` : ""}`
      : null;
  const [initial] = useState(() => initialDraft ?? DEFAULT_DRAFT);
  const hydratedStorageKeyRef = useRef<string | null>(null);
  const draftRef = useRef<PostDraftState>(initial);
  const defaultAccountIdsRef = useRef<string[] | null>(null);
  const [isHydrated, setIsHydrated] = useState(initialDraft !== undefined);
  const [storageError, setStorageError] = useState<string | null>(null);
  const recoveryStorageKey = session?.user?.id ? `simplepost:recovery-draft:v1:${session.user.id}` : null;
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(initial.expectedUpdatedAt);
  const [message, setMessageState] = useState(initial.message);
  const [media, setMediaState] = useState<MediaFile[]>(initial.media);
  const [selectedAccountIds, setSelectedAccountIdsState] = useState<string[]>(initial.selectedAccountIds);
  const [postingMode, setPostingModeState] = useState<PostDraftState["postingMode"]>(initial.postingMode);
  const [scheduledDate, setScheduledDateState] = useState(initial.scheduledDate);
  const [scheduledTime, setScheduledTimeState] = useState(initial.scheduledTime);
  const [accountOptions, setAccountOptionsState] = useState<AccountOptionsMap>(initial.accountOptions);
  const [accountOverrides, setAccountOverridesState] = useState<DraftAccountOverridesMap>(initial.accountOverrides);
  const [repostSettings, setRepostSettingsState] = useState<DraftRepostSettings>(initial.repostSettings);
  const [linkUtm, setLinkUtmState] = useState<LinkUtmDraft>(initial.linkUtm ?? null);
  const [firstComment, setFirstCommentState] = useState<DraftFirstCommentSettings>(
    initial.firstComment ?? DEFAULT_DRAFT.firstComment,
  );
  const [thread, setThreadState] = useState<ThreadSegment[]>(initial.thread);
  const [quotePostId, setQuotePostIdState] = useState<string | null>(initial.quotePostId);
  const [preview, setPreview] = useState(initial.preview);
  const [planning, setPlanningState] = useState<WorkspacePlanning | null>(initial.planning ?? null);

  const setDraftState = useCallback((draft: PostDraftState) => {
    draftRef.current = draft;
    setExpectedUpdatedAt(draft.expectedUpdatedAt);
    setMessageState(draft.message);
    setMediaState(draft.media);
    setSelectedAccountIdsState(draft.selectedAccountIds);
    setPostingModeState(draft.postingMode);
    setScheduledDateState(draft.scheduledDate);
    setScheduledTimeState(draft.scheduledTime);
    setAccountOptionsState(draft.accountOptions);
    setAccountOverridesState(draft.accountOverrides);
    setRepostSettingsState(draft.repostSettings);
    setLinkUtmState(draft.linkUtm ?? null);
    setFirstCommentState(draft.firstComment ?? DEFAULT_DRAFT.firstComment);
    setThreadState(draft.thread);
    setQuotePostIdState(draft.quotePostId);
    setPreview(draft.preview);
    setPlanningState(draft.planning ?? null);
  }, []);

  const persistDraft = useCallback(
    (nextDraft: PostDraftState) => {
      if (!storageKey || hydratedStorageKeyRef.current !== storageKey) {
        return false;
      }

      try {
        if (hasPersistableDraft(nextDraft, defaultAccountIdsRef.current)) {
          window.localStorage.setItem(storageKey, JSON.stringify(createStoredDraft(nextDraft)));
        } else {
          window.localStorage.removeItem(storageKey);
        }
        setStorageError(null);
        return true;
      } catch (error) {
        setStorageError(getStorageErrorMessage(error));
        return false;
      }
    },
    [storageKey],
  );

  const updateDraft = useCallback(
    (updates: Partial<PostDraftState>) => {
      const nextDraft = { ...draftRef.current, ...updates };
      if (!nextDraft.message.trim() && !nextDraft.thread.some((item) => item.message.trim()))
        nextDraft.preview = undefined;
      setDraftState(nextDraft);
      persistDraft(nextDraft);
    },
    [persistDraft, setDraftState],
  );

  const setMessage = useCallback((value: string) => updateDraft({ message: value }), [updateDraft]);
  const setMedia = useCallback((value: MediaFile[]) => updateDraft({ media: value }), [updateDraft]);
  const setSelectedAccountIds = useCallback(
    (value: string[]) => updateDraft({ selectedAccountIds: value }),
    [updateDraft],
  );
  const applyDefaultAccountIds = useCallback(
    (accountIds: string[]) => {
      if (defaultAccountIdsRef.current || hasPersistableDraft(draftRef.current)) return;

      // A preselection alone should not create a draft or trigger an import warning.
      defaultAccountIdsRef.current = accountIds;
      setDraftState({ ...draftRef.current, selectedAccountIds: accountIds });
    },
    [setDraftState],
  );
  const setPostingMode = useCallback((value: PostingMode) => updateDraft({ postingMode: value }), [updateDraft]);
  const setScheduledDate = useCallback((value: string) => updateDraft({ scheduledDate: value }), [updateDraft]);
  const setScheduledTime = useCallback((value: string) => updateDraft({ scheduledTime: value }), [updateDraft]);
  const setAccountOptions = useCallback(
    (value: AccountOptionsMap) => {
      // A Story has no feed setting. Keep the hidden preference in the local
      // draft across edits, including the switch back to a Reel.
      const next = { ...value };
      for (const [id, options] of Object.entries(value)) {
        const previous = draftRef.current.accountOptions[id];
        if (
          options &&
          previous?.placement === "story" &&
          previous.shareToFeed !== undefined &&
          options.shareToFeed === undefined
        ) {
          next[id] = { ...options, shareToFeed: previous.shareToFeed };
        }
      }
      updateDraft({ accountOptions: next });
    },
    [updateDraft],
  );
  const setAccountOverrides = useCallback(
    (value: DraftAccountOverridesMap) => updateDraft({ accountOverrides: value }),
    [updateDraft],
  );
  const setRepostSettings = useCallback(
    (value: DraftRepostSettings) => updateDraft({ repostSettings: value }),
    [updateDraft],
  );
  const setLinkUtm = useCallback((value: LinkUtmDraft) => updateDraft({ linkUtm: value }), [updateDraft]);
  const setFirstComment = useCallback(
    (value: DraftFirstCommentSettings) => updateDraft({ firstComment: value }),
    [updateDraft],
  );
  const setThread = useCallback((value: ThreadSegment[]) => updateDraft({ thread: value }), [updateDraft]);
  const setSplitReplies = useCallback(
    (replies: ThreadSegment[]) => {
      // Older customizations can implicitly inherit the main thread. They were
      // excluded from the split budget and should keep their original content.
      const overrides = { ...draftRef.current.accountOverrides };
      for (const [id, override] of Object.entries(overrides)) {
        if (override.enabled && !override.thread) overrides[id] = { ...override, thread: [] };
      }
      updateDraft({ thread: replies, accountOverrides: overrides });
    },
    [updateDraft],
  );
  const setQuotePostId = useCallback((value: string | null) => updateDraft({ quotePostId: value }), [updateDraft]);
  const setPlanning = useCallback((value: WorkspacePlanning) => updateDraft({ planning: value }), [updateDraft]);

  const draft = useMemo<PostDraftState>(
    () => ({
      message,
      media,
      selectedAccountIds,
      postingMode,
      scheduledDate,
      scheduledTime,
      accountOptions,
      accountOverrides,
      repostSettings,
      linkUtm,
      firstComment,
      thread,
      quotePostId,
      preview,
      planning,
    }),
    [
      accountOptions,
      accountOverrides,
      message,
      media,
      postingMode,
      repostSettings,
      linkUtm,
      firstComment,
      scheduledDate,
      scheduledTime,
      selectedAccountIds,
      thread,
      quotePostId,
      preview,
      planning,
    ],
  );

  const [savedDraft, setSavedDraft] = useState(() => draftFingerprint(initial));
  const isDirty = useMemo(
    () => initialDraft !== undefined && draftFingerprint(draft) !== savedDraft,
    [draft, initialDraft, savedDraft],
  );
  const markSaved = useCallback(() => setSavedDraft(draftFingerprint(draftRef.current)), []);
  const hasDraftContent = useMemo(() => hasPersistableDraft(draft, defaultAccountIdsRef.current), [draft]);

  const clearRecoveryDraft = useCallback(() => {
    if (!recoveryStorageKey) return;
    try {
      window.sessionStorage.removeItem(recoveryStorageKey);
    } catch {
      /* Saved server data remains authoritative. */
    }
  }, [recoveryStorageKey]);

  const saveRecoveryDraft = useCallback(
    (returnTo: string, accountIds: string[]) => {
      if (!recoveryStorageKey) return false;
      try {
        window.sessionStorage.setItem(
          recoveryStorageKey,
          JSON.stringify({
            path: returnTo,
            savedAt: Date.now(),
            draft: { ...draftRef.current, selectedAccountIds: accountIds },
          }),
        );
        return true;
      } catch (error) {
        setStorageError(getStorageErrorMessage(error));
        return false;
      }
    },
    [recoveryStorageKey],
  );

  useEffect(() => {
    if (!storageKey) {
      return;
    }

    hydratedStorageKeyRef.current = null;
    defaultAccountIdsRef.current = null;

    try {
      const storedValue = window.localStorage.getItem(storageKey);
      if (!storedValue) {
        setDraftState(DEFAULT_DRAFT);
        setStorageError(null);
        hydratedStorageKeyRef.current = storageKey;
        setIsHydrated(true);
        return;
      }

      const parsed = JSON.parse(storedValue) as unknown;
      const storedDraft = normalizeStoredDraft(parsed);
      if (storedDraft) {
        setDraftState(storedDraft);
      } else {
        window.localStorage.removeItem(storageKey);
        setDraftState(DEFAULT_DRAFT);
      }
      setStorageError(null);
    } catch {
      setDraftState(DEFAULT_DRAFT);
      setStorageError("Draft could not be loaded from this browser.");
    } finally {
      hydratedStorageKeyRef.current = storageKey;
      setIsHydrated(true);
    }
  }, [setDraftState, storageKey]);

  // One tab-scoped snapshot survives full-page provider authorization. Consume
  // it only on the intended editor, after the normal draft has hydrated.
  useEffect(() => {
    if (!recoveryStorageKey || !isHydrated) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("resumeDraft") !== "1") return;
    const clearMarker = () => {
      params.delete("resumeDraft");
      const search = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`,
      );
    };
    try {
      const value = window.sessionStorage.getItem(recoveryStorageKey);
      if (!value) {
        clearMarker();
        return;
      }
      const recovery = JSON.parse(value);
      if (!Number.isFinite(recovery.savedAt) || Date.now() - recovery.savedAt > 3_600_000) {
        window.sessionStorage.removeItem(recoveryStorageKey);
        clearMarker();
        return;
      }
      if (recovery.path !== window.location.pathname) return;
      const recoveredDraft = normalizeStoredDraft(recovery.draft);
      if (recoveredDraft) {
        setDraftState({
          ...recoveredDraft,
          expectedUpdatedAt: recoveredDraft.expectedUpdatedAt ?? initial.expectedUpdatedAt,
        });
        persistDraft(recoveredDraft);
      }
      window.sessionStorage.removeItem(recoveryStorageKey);
      clearMarker();
    } catch {
      setStorageError("Draft could not be restored from this browser.");
    }
  }, [initial.expectedUpdatedAt, isHydrated, persistDraft, recoveryStorageKey, setDraftState]);

  const updateAccountOverride = useCallback(
    (accountId: string, updates: Partial<DraftAccountOverride>) => {
      const currentOverrides = draftRef.current.accountOverrides;
      const current = currentOverrides[accountId] || { enabled: false, message: "", media: [] };

      updateDraft({
        accountOverrides: {
          ...currentOverrides,
          [accountId]: {
            ...current,
            ...updates,
          },
        },
      });
    },
    [updateDraft],
  );

  const setAccountOverrideEnabled = useCallback(
    (accountId: string, enabled: boolean) => {
      updateAccountOverride(accountId, { enabled });
    },
    [updateAccountOverride],
  );

  const setAccountOverrideMessage = useCallback(
    (accountId: string, overrideMessage: string) => {
      updateAccountOverride(accountId, { message: overrideMessage });
    },
    [updateAccountOverride],
  );

  const setAccountOverrideMedia = useCallback(
    (accountId: string, overrideMedia: MediaFile[]) => {
      updateAccountOverride(accountId, { media: overrideMedia });
    },
    [updateAccountOverride],
  );

  const setAccountOverrideThread = useCallback(
    (accountId: string, overrideThread: ThreadSegment[] | undefined) => {
      updateAccountOverride(accountId, { thread: overrideThread });
    },
    [updateAccountOverride],
  );

  const addThreadSegment = useCallback(() => {
    updateDraft({ thread: [...draftRef.current.thread, { message: "" }] });
  }, [updateDraft]);

  const removeThreadSegment = useCallback(
    (index: number) => {
      updateDraft({ thread: draftRef.current.thread.filter((_, i) => i !== index) });
    },
    [updateDraft],
  );

  const updateThreadSegmentMessage = useCallback(
    (index: number, segmentMessage: string) => {
      updateDraft({
        thread: draftRef.current.thread.map((seg, i) => (i === index ? { ...seg, message: segmentMessage } : seg)),
      });
    },
    [updateDraft],
  );

  const updateThreadSegmentMedia = useCallback(
    (index: number, segmentMedia: MediaFile[]) => {
      updateDraft({
        thread: draftRef.current.thread.map((seg, i) => (i === index ? { ...seg, media: segmentMedia } : seg)),
      });
    },
    [updateDraft],
  );

  const resetDraft = useCallback(() => {
    if (storageKey) {
      try {
        window.localStorage.removeItem(storageKey);
        setStorageError(null);
      } catch (error) {
        setStorageError(getStorageErrorMessage(error));
      }
    }

    setDraftState(DEFAULT_DRAFT);
  }, [setDraftState, storageKey]);

  // Persist the replacement atomically. A quota failure must leave the prior draft intact.
  const applyPreview = useCallback(
    (id: string, platform: string, message: string, thread: string[]) => {
      const next: PostDraftState = {
        ...DEFAULT_DRAFT,
        message,
        postingMode: "draft",
        thread: thread.map((text) => ({ message: text })),
        preview: { id, platform },
      };
      if (!persistDraft(next)) return false;
      clearRecoveryDraft();
      setDraftState(next);
      return true;
    },
    [clearRecoveryDraft, persistDraft, setDraftState],
  );

  const importDraft = useCallback(
    (fields: ImportedDraft) => {
      const next = { ...DEFAULT_DRAFT, ...fields };
      setDraftState(next);
      persistDraft(next);
    },
    [setDraftState, persistDraft],
  );
  // Expose only applicable options to validation, previews and submissions.
  const publishingOptions = useMemo(() => {
    const next = { ...accountOptions };
    for (const [id, options] of Object.entries(accountOptions)) {
      if (options?.placement === "story" && options.shareToFeed !== undefined) {
        const { shareToFeed: _hidden, ...story } = options;
        next[id] = story;
      }
    }
    return next;
  }, [accountOptions]);
  const value = useMemo<PostDraftContextValue>(
    () => ({
      workspaceId,
      expectedUpdatedAt,
      hasDraftContent,
      isDirty,
      markSaved,
      isHydrated,
      storageError: storageErrorCopy(storageError, copy),
      message,
      media,
      selectedAccountIds,
      postingMode,
      scheduledDate,
      scheduledTime,
      accountOptions: publishingOptions,
      accountOverrides,
      repostSettings,
      linkUtm,
      firstComment,
      thread,
      quotePostId,
      preview,
      planning,
      setMessage,
      setMedia,
      setSelectedAccountIds,
      applyDefaultAccountIds,
      setPostingMode,
      setScheduledDate,
      setScheduledTime,
      setAccountOptions,
      setAccountOverrides,
      setRepostSettings,
      setLinkUtm,
      setFirstComment,
      setThread,
      setSplitReplies,
      setQuotePostId,
      setPlanning,
      updateAccountOverride,
      setAccountOverrideEnabled,
      setAccountOverrideMessage,
      setAccountOverrideMedia,
      setAccountOverrideThread,
      addThreadSegment,
      removeThreadSegment,
      updateThreadSegmentMessage,
      updateThreadSegmentMedia,
      applyPreview,
      importDraft,
      resetDraft,
      saveRecoveryDraft,
      clearRecoveryDraft,
    }),
    [
      workspaceId,
      expectedUpdatedAt,
      copy,
      publishingOptions,
      accountOverrides,
      hasDraftContent,
      isDirty,
      markSaved,
      isHydrated,
      message,
      media,
      postingMode,
      repostSettings,
      linkUtm,
      firstComment,
      scheduledDate,
      scheduledTime,
      selectedAccountIds,
      storageError,
      thread,
      quotePostId,
      preview,
      planning,
      setMessage,
      setMedia,
      setSelectedAccountIds,
      applyDefaultAccountIds,
      setPostingMode,
      setScheduledDate,
      setScheduledTime,
      setAccountOptions,
      setAccountOverrides,
      setRepostSettings,
      setLinkUtm,
      setFirstComment,
      setThread,
      setSplitReplies,
      setQuotePostId,
      setPlanning,
      updateAccountOverride,
      setAccountOverrideEnabled,
      setAccountOverrideMedia,
      setAccountOverrideMessage,
      setAccountOverrideThread,
      applyPreview,
      importDraft,
      resetDraft,
      saveRecoveryDraft,
      clearRecoveryDraft,
      addThreadSegment,
      removeThreadSegment,
      updateThreadSegmentMessage,
      updateThreadSegmentMedia,
    ],
  );

  return <PostDraftContext.Provider value={value}>{children}</PostDraftContext.Provider>;
}

/** The draft when rendered inside a provider, or null while an edited post is still loading. */
export function useOptionalPostDraft() {
  return useContext(PostDraftContext);
}

export function usePostDraft() {
  const context = useContext(PostDraftContext);
  if (!context) {
    throw new Error("usePostDraft must be used within PostDraftProvider");
  }
  return context;
}
