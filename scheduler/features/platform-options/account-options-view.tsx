"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ImageIcon, Loader2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { getPlatformById, getAccountDisplayName } from "@/components/visual/platforms";
import { HiveFields } from "@/features/platform-options/hive-fields";
import { LemmyOptions } from "@/features/platform-options/lemmy-options";
import { MastodonOptions } from "@/features/platform-options/mastodon-options";
import { mergeAccountOptions } from "@/features/platform-options/merge-account-options";
import { MisskeyOptions } from "@/features/platform-options/misskey-options";
import { SteemFields } from "@/features/platform-options/steem-fields";
import { VimeoOptions } from "@/features/platform-options/vimeo-options";
import { WordPressFields } from "@/features/platform-options/wordpress-fields";
import { isPreviewOnlyConnectedAccount } from "@/lib/accounts/account-state";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { privacyLabel } from "@/lib/i18n/tiktok-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { TIKTOK_PRIVACY_LABELS } from "@/lib/tiktok/creator-info";
import type { TikTokCreatorInfo, TikTokPrivacyLevel } from "@/lib/tiktok/creator-info";
import type { AccountOptionsMap, ConnectedAccount, MediaFile } from "@/types";

type OptionsAccount = Parameters<typeof getAccountDisplayName>[0] &
  Pick<ConnectedAccount, "id" | "platform" | "previewOnly" | "tokenMetadata"> & {
    credentialStatus?: Pick<NonNullable<ConnectedAccount["credentialStatus"]>, "action" | "severity" | "message"> & {
      lastRefreshError?: string | null;
    };
  };

export interface AccountOptionsProps {
  workspaceId?: string;
  storeThumbnail?: (file: File) => Promise<string>;
  selectedAccountIds: string[];
  options: AccountOptionsMap;
  onOptionsChange: (options: AccountOptionsMap) => void;
  media?: MediaFile[];
  onBlockingChange?: (blocked: boolean) => void;
}

export interface PinterestBoard {
  id: string;
  name: string;
  description: string | null;
  pinCount: number;
}

const asString = (value: unknown): string => (typeof value === "string" ? value : "");
const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
const asBoolean = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);

const MAX_YOUTUBE_THUMBNAIL_SIZE = 2 * 1024 * 1024;
const YOUTUBE_TITLE_MAX_LENGTH = 100;
const YOUTUBE_DESCRIPTION_MAX_LENGTH = 5000;
const YOUTUBE_THUMBNAIL_TYPES = new Set(["image/jpeg", "image/png"]);

const TIKTOK_PRIVACY_VALUES = new Set<string>(Object.keys(TIKTOK_PRIVACY_LABELS));

function isTikTokPrivacyLevel(value: string): value is TikTokPrivacyLevel {
  return TIKTOK_PRIVACY_VALUES.has(value);
}

function legacyVisibilityToPrivacyLevel(value: string): TikTokPrivacyLevel | undefined {
  switch (value) {
    case "public": {
      return "PUBLIC_TO_EVERYONE";
    }
    case "friends": {
      return "MUTUAL_FOLLOW_FRIENDS";
    }
    case "private": {
      return "SELF_ONLY";
    }
    default: {
      return undefined;
    }
  }
}

function isPreviewOnlyAccount(account: OptionsAccount) {
  return isPreviewOnlyConnectedAccount(account);
}

function accountNeedsReconnect(account: OptionsAccount) {
  return (
    account.credentialStatus?.action === "reconnect" ||
    account.credentialStatus?.severity === "error" ||
    Boolean(account.credentialStatus?.lastRefreshError)
  );
}

function shouldSkipRemoteOptions(account: OptionsAccount) {
  return isPreviewOnlyAccount(account) || accountNeedsReconnect(account);
}

function getCredentialNotice(account: OptionsAccount, fallback: string, copy: SourceCopy) {
  if (account.credentialStatus?.lastRefreshError) {
    return copy("{{message}} Last refresh failed: {{error}}", {
      message: account.credentialStatus.message,
      error: account.credentialStatus.lastRefreshError,
    });
  }

  return account.credentialStatus?.message || fallback;
}

function normalizeImageContentType(file: File) {
  if (file.type === "image/jpg") return "image/jpeg";
  if (file.type) return file.type;

  const extension = file.name.split(".").pop()?.toLowerCase();
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "png") return "image/png";
  return "";
}

async function getPresignedThumbnailUrl(
  filename: string,
  contentType: string,
  size: number,
  copy: SourceCopy,
): Promise<{
  uploadUrl: string;
  publicUrl: string;
}> {
  const response = await fetch("/api/v1/upload/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, contentType, size, isThumbnail: true }),
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data as { error?: string; message?: string }).error || copy("Failed to get upload URL"));
  }

  return response.json();
}

async function uploadToStorage(uploadUrl: string, file: File, contentType: string, copy: SourceCopy): Promise<void> {
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: file,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      copy("Upload failed ({{status, number}}): {{error}}", {
        status: response.status,
        error: text || response.statusText,
      }),
    );
  }
}

async function uploadThumbnailViaServer(file: File, copy: SourceCopy): Promise<string> {
  const formData = new FormData();
  formData.append("file", file, file.name);

  const response = await fetch("/api/v1/upload", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data as { error?: string; message?: string }).error || copy("Failed to upload thumbnail"));
  }

  const result = (await response.json()) as { url: string };
  return result.url;
}

async function uploadYouTubeThumbnail(
  file: File,
  copy: SourceCopy,
  store?: (file: File) => Promise<string>,
): Promise<string> {
  if (file.size > MAX_YOUTUBE_THUMBNAIL_SIZE) {
    throw new Error(copy("YouTube thumbnails must be 2MB or smaller."));
  }

  const contentType = normalizeImageContentType(file);
  if (!YOUTUBE_THUMBNAIL_TYPES.has(contentType)) {
    throw new Error(copy("YouTube thumbnails must be JPG or PNG images."));
  }

  if (store) return store(file);

  try {
    const { uploadUrl, publicUrl } = await getPresignedThumbnailUrl(file.name, contentType, file.size, copy);
    await uploadToStorage(uploadUrl, file, contentType, copy);
    return publicUrl;
  } catch {
    return uploadThumbnailViaServer(file, copy);
  }
}

export function AccountOptionsView({
  accounts,
  loading,
  loadBoards,
  loadTikTokCreator,
  allowThumbnailUpload = true,
  storeThumbnail,
  selectedAccountIds,
  options,
  onOptionsChange,
  media = [],
  onBlockingChange,
}: AccountOptionsProps & {
  accounts: OptionsAccount[];
  loading?: boolean;
  loadBoards: (accountId: string) => Promise<PinterestBoard[]>;
  loadTikTokCreator: (accountId: string, signal: AbortSignal) => Promise<TikTokCreatorInfo>;
  allowThumbnailUpload?: boolean;
}) {
  const { copy, locale } = useUiCopy();
  const thumbnailInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const optionsRef = useRef(options);
  const [pinterestBoards, setPinterestBoards] = useState<Record<string, PinterestBoard[]>>({});
  const [boardsLoading, setBoardsLoading] = useState<Record<string, boolean>>({});
  const [boardsError, setBoardsError] = useState<Record<string, string | null>>({});
  const [thumbnailUploads, setThumbnailUploads] = useState<Record<string, boolean>>({});
  const [thumbnailErrors, setThumbnailErrors] = useState<Record<string, string | null>>({});
  const [tiktokCreatorInfo, setTikTokCreatorInfo] = useState<Record<string, TikTokCreatorInfo>>({});
  const [tiktokInfoLoading, setTikTokInfoLoading] = useState<Record<string, boolean>>({});
  const [tiktokInfoErrors, setTikTokInfoErrors] = useState<Record<string, string | null>>({});

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const updateOptions = useCallback(
    (accountId: string, updates: Record<string, unknown>) => {
      const currentOptions = optionsRef.current;
      const nextOptions = mergeAccountOptions(currentOptions, accountId, updates);
      optionsRef.current = nextOptions;
      onOptionsChange(nextOptions);
    },
    [onOptionsChange],
  );

  const updateOption = useCallback(
    (accountId: string, key: string, value: unknown) => {
      updateOptions(accountId, { [key]: value });
    },
    [updateOptions],
  );

  // Fetch Pinterest boards for selected Pinterest accounts
  const fetchBoards = useCallback(
    async (accountId: string) => {
      setBoardsLoading((prev) => ({ ...prev, [accountId]: true }));
      setBoardsError((prev) => ({ ...prev, [accountId]: null }));

      try {
        const boards = await loadBoards(accountId);
        setPinterestBoards((prev) => ({ ...prev, [accountId]: boards }));
      } catch (error) {
        setBoardsError((prev) => ({
          ...prev,
          [accountId]: error instanceof Error ? error.message : copy("Failed to fetch boards"),
        }));
      } finally {
        setBoardsLoading((prev) => ({ ...prev, [accountId]: false }));
      }
    },
    [copy, loadBoards],
  );

  useEffect(() => {
    const pinterestAccountIds = accounts
      .filter(
        (acc: OptionsAccount) =>
          acc.platform.toLowerCase() === "pinterest" &&
          selectedAccountIds.includes(acc.id) &&
          !shouldSkipRemoteOptions(acc) &&
          !pinterestBoards[acc.id],
      )
      .map((acc: OptionsAccount) => acc.id);

    for (const accountId of pinterestAccountIds) {
      fetchBoards(accountId);
    }
  }, [accounts, selectedAccountIds, pinterestBoards, fetchBoards]);

  useEffect(() => {
    const tiktokAccountIds = accounts
      .filter(
        (acc: OptionsAccount) =>
          acc.platform.toLowerCase() === "tiktok" &&
          selectedAccountIds.includes(acc.id) &&
          !shouldSkipRemoteOptions(acc),
      )
      .map((acc: OptionsAccount) => acc.id);

    const retainSelectedAccounts = <T,>(prev: Record<string, T>): Record<string, T> => {
      const entries = Object.entries(prev).filter(([accountId]) => tiktokAccountIds.includes(accountId));
      return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries);
    };

    setTikTokCreatorInfo(retainSelectedAccounts);
    setTikTokInfoErrors(retainSelectedAccounts);
    setTikTokInfoLoading(retainSelectedAccounts);

    if (tiktokAccountIds.length === 0) {
      return;
    }

    const controllers = new Map<string, AbortController>();

    for (const accountId of tiktokAccountIds) {
      const controller = new AbortController();
      controllers.set(accountId, controller);
      setTikTokInfoLoading((prev) => ({ ...prev, [accountId]: true }));
      setTikTokInfoErrors((prev) => ({ ...prev, [accountId]: null }));

      loadTikTokCreator(accountId, controller.signal)
        .then((creatorInfo) => {
          if (!controller.signal.aborted) setTikTokCreatorInfo((prev) => ({ ...prev, [accountId]: creatorInfo }));
        })
        .catch((error) => {
          if (controller.signal.aborted) {
            return;
          }
          setTikTokInfoErrors((prev) => ({
            ...prev,
            [accountId]: error instanceof Error ? error.message : copy("Failed to fetch TikTok creator info"),
          }));
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setTikTokInfoLoading((prev) => ({ ...prev, [accountId]: false }));
          }
        });
    }

    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
    };
  }, [accounts, selectedAccountIds, copy, loadTikTokCreator]);

  const selectedAccounts = useMemo(
    () => accounts.filter((acc: { id: string }) => selectedAccountIds.includes(acc.id)),
    [accounts, selectedAccountIds],
  );
  const hasTikTokVideo = media.some((file) => file.type === "video");
  const hasTikTokPhotoOnly = media.length > 0 && media.every((file) => file.type === "image");
  const maxSelectedVideoDurationSec = media
    .filter((file) => file.type === "video" && typeof file.durationSec === "number")
    .reduce<number | null>((max, file) => Math.max(max ?? 0, file.durationSec ?? 0), null);

  useEffect(() => {
    for (const account of selectedAccounts) {
      if (account.platform.toLowerCase() !== "tiktok") continue;
      const current = options[account.id] ?? {};
      const patch: Record<string, unknown> = {};
      if (!hasTikTokPhotoOnly && current.autoAddMusic === true) patch.autoAddMusic = false;
      if (
        current.photoCoverIndex !== undefined &&
        (!hasTikTokPhotoOnly || Number(current.photoCoverIndex) >= media.length)
      )
        patch.photoCoverIndex = undefined;
      if (Object.keys(patch).length > 0) updateOptions(account.id, patch);
    }
  }, [hasTikTokPhotoOnly, media.length, options, selectedAccounts, updateOptions]);

  const getTikTokPrivacyLevel = useCallback(
    (accountOptions: Record<string, unknown>): TikTokPrivacyLevel | undefined => {
      const privacyLevel = asString(accountOptions.privacyLevel);
      if (isTikTokPrivacyLevel(privacyLevel)) {
        return privacyLevel;
      }
      return legacyVisibilityToPrivacyLevel(asString(accountOptions.visibility));
    },
    [],
  );

  const getTikTokBlockingReasons = (account: OptionsAccount, accountOptions: Record<string, unknown>) => {
    if ((asString(accountOptions.publishMode) || "public") === "draft") {
      return [];
    }

    const reasons: string[] = [];
    const creatorInfo = tiktokCreatorInfo[account.id];
    const privacyLevel = getTikTokPrivacyLevel(accountOptions);
    const commercialDisclosure = asBoolean(accountOptions.commercialContentDisclosure, false);
    const discloseYourBrand = asBoolean(accountOptions.discloseYourBrand, false);
    const discloseBrandedContent = asBoolean(accountOptions.discloseBrandedContent, false);

    if (accountNeedsReconnect(account)) {
      reasons.push(
        getCredentialNotice(account, copy("Reconnect this TikTok account to load publishing options."), copy),
      );
      return reasons;
    }

    if (tiktokInfoLoading[account.id] || (!creatorInfo && !tiktokInfoErrors[account.id])) {
      reasons.push(copy("Checking latest TikTok creator info."));
    }
    if (tiktokInfoErrors[account.id]) {
      reasons.push(tiktokInfoErrors[account.id]!);
    }
    if (creatorInfo?.canPost === false) {
      reasons.push(creatorInfo.blockReason || copy("TikTok says this account cannot post right now."));
    }
    if (!privacyLevel) {
      reasons.push(copy("Select a TikTok privacy status."));
    } else if (creatorInfo && !creatorInfo.privacyLevelOptions.includes(privacyLevel)) {
      reasons.push(copy("Select one of the privacy statuses currently available for this TikTok account."));
    }
    if (commercialDisclosure && !discloseYourBrand && !discloseBrandedContent) {
      reasons.push(copy("You need to indicate if your content promotes yourself, a third party, or both."));
    }
    if (discloseBrandedContent && privacyLevel === "SELF_ONLY") {
      reasons.push(copy("Branded content visibility cannot be set to private."));
    }
    if (
      hasTikTokVideo &&
      creatorInfo?.maxVideoPostDurationSec &&
      maxSelectedVideoDurationSec &&
      maxSelectedVideoDurationSec > creatorInfo.maxVideoPostDurationSec
    ) {
      reasons.push(
        copy("This video exceeds this creator’s TikTok limit of {{duration}}.", {
          duration: new Intl.NumberFormat(locale, { style: "unit", unit: "second" }).format(
            creatorInfo.maxVideoPostDurationSec,
          ),
        }),
      );
    }
    if (creatorInfo?.commentDisabled && asBoolean(accountOptions.allowComment, false)) {
      reasons.push(copy("Comments are disabled by this TikTok account's settings."));
    }
    if (hasTikTokVideo && creatorInfo?.duetDisabled && asBoolean(accountOptions.allowDuet, false)) {
      reasons.push(copy("Duet is disabled by this TikTok account's settings."));
    }
    if (hasTikTokVideo && creatorInfo?.stitchDisabled && asBoolean(accountOptions.allowStitch, false)) {
      reasons.push(copy("Stitch is disabled by this TikTok account's settings."));
    }

    return reasons;
  };

  const tiktokBlocked = selectedAccounts.some((account) => {
    if (account.platform.toLowerCase() !== "tiktok") {
      return false;
    }
    return getTikTokBlockingReasons(account, (options[account.id] ?? {}) as Record<string, unknown>).length > 0;
  });

  useEffect(() => {
    onBlockingChange?.(tiktokBlocked);
  }, [onBlockingChange, tiktokBlocked]);

  useEffect(() => {
    for (const account of selectedAccounts) {
      if (account.platform.toLowerCase() !== "tiktok") {
        continue;
      }

      const creatorInfo = tiktokCreatorInfo[account.id];
      if (!creatorInfo) {
        continue;
      }

      const accountOptions = (options[account.id] ?? {}) as Record<string, unknown>;
      const privacyLevel = getTikTokPrivacyLevel(accountOptions);
      const updates: Record<string, unknown> = {};

      if (creatorInfo.commentDisabled && accountOptions.allowComment === true) {
        updates.allowComment = false;
      }
      if ((creatorInfo.duetDisabled || hasTikTokPhotoOnly) && accountOptions.allowDuet === true) {
        updates.allowDuet = false;
      }
      if ((creatorInfo.stitchDisabled || hasTikTokPhotoOnly) && accountOptions.allowStitch === true) {
        updates.allowStitch = false;
      }
      if (accountOptions.discloseBrandedContent === true && privacyLevel === "SELF_ONLY") {
        updates.privacyLevel = undefined;
      }

      if (Object.keys(updates).length > 0) {
        updateOptions(account.id, updates);
      }
    }
  }, [getTikTokPrivacyLevel, hasTikTokPhotoOnly, options, selectedAccounts, tiktokCreatorInfo, updateOptions]);

  if (selectedAccountIds.length === 0) {
    return null;
  }

  if (loading || selectedAccounts.length === 0) {
    return null;
  }

  const handleThumbnailFile = async (accountId: string, file: File | undefined) => {
    if (!file || !allowThumbnailUpload) return;

    setThumbnailUploads((prev) => ({ ...prev, [accountId]: true }));
    setThumbnailErrors((prev) => ({ ...prev, [accountId]: null }));

    try {
      const thumbnailUrl = await uploadYouTubeThumbnail(file, copy, storeThumbnail);
      updateOption(accountId, "thumbnailUrl", thumbnailUrl);
    } catch (error) {
      setThumbnailErrors((prev) => ({
        ...prev,
        [accountId]: error instanceof Error ? error.message : copy("Failed to upload thumbnail"),
      }));
    } finally {
      setThumbnailUploads((prev) => ({ ...prev, [accountId]: false }));
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="section-kicker">
          <span className="section-kicker-dot" />
          <span className="section-kicker-label">{copy("Platform options")}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          {copy("Configure platform-specific settings for selected accounts.")}
        </p>
      </div>

      {selectedAccounts.map((account: OptionsAccount) => {
        const platformId = account.platform.toLowerCase();
        const platformConfig = getPlatformById(platformId);
        if (!platformConfig) return null;

        const accountOptions = (options[account.id] ?? {}) as Record<string, unknown>;
        const thumbnailUrl = asString(accountOptions.thumbnailUrl);
        const thumbnailUploading = thumbnailUploads[account.id] === true;
        const thumbnailError = thumbnailErrors[account.id];
        const tiktokInfo = tiktokCreatorInfo[account.id];
        const reconnectNotice = getCredentialNotice(
          account,
          copy("Reconnect this {{platform}} account.", { platform: platformConfig.name }),
          copy,
        );
        const remoteOptionsUnavailable = accountNeedsReconnect(account);
        const tiktokPrivacyLevel = getTikTokPrivacyLevel(accountOptions);
        const tiktokBlockingReasons =
          account.platform.toLowerCase() === "tiktok" ? getTikTokBlockingReasons(account, accountOptions) : [];
        const tiktokCommercialDisclosure = asBoolean(accountOptions.commercialContentDisclosure, false);
        const tiktokDiscloseYourBrand = asBoolean(accountOptions.discloseYourBrand, false);
        const tiktokDiscloseBrandedContent = asBoolean(accountOptions.discloseBrandedContent, false);

        return (
          <Card key={account.id} className="p-5 space-y-4">
            <div className="flex items-center gap-2 pb-1">
              <div className={`w-1.5 h-1.5 rounded-[1px] ${platformConfig.color} flex-shrink-0`} />
              <h4 className="text-sm font-medium">
                {getAccountDisplayName(account)}{" "}
                <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground ml-1">
                  {platformConfig.name}
                </span>
              </h4>
            </div>

            {/* X (Twitter) Options */}
            {account.platform === "x" && (
              <div>
                <Label htmlFor={`${account.id}-replyToId`} className="text-sm text-muted-foreground">
                  {copy("Reply To ID (optional)")}{" "}
                </Label>
                <Input
                  id={`${account.id}-replyToId`}
                  placeholder={copy("Tweet ID to reply to")}
                  value={asString(accountOptions.replyToId)}
                  onChange={(e) => updateOption(account.id, "replyToId", e.target.value || undefined)}
                  className="mt-1 border-border"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  {copy("Create a reply or thread by providing a tweet ID to reply to")}{" "}
                </p>
              </div>
            )}

            {(account.platform === "vimeo" || account.platform === "peertube") && (
              <VimeoOptions options={accountOptions} update={(key, value) => updateOption(account.id, key, value)} />
            )}
            {/* YouTube Options */}
            {account.platform === "youtube" && (
              <>
                <div>
                  <Label htmlFor={`${account.id}-privacyStatus`} className="text-sm text-muted-foreground">
                    {copy("Privacy Status")}{" "}
                  </Label>
                  <Select
                    value={asString(accountOptions.privacyStatus) || "private"}
                    onValueChange={(value) =>
                      updateOption(account.id, "privacyStatus", value as "public" | "private" | "unlisted")
                    }>
                    <SelectTrigger id={`${account.id}-privacyStatus`} className="mt-1 border-border">
                      <SelectValue placeholder={copy("Select privacy status")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="private">{copy("Private")}</SelectItem>
                      <SelectItem value="unlisted">{copy("Unlisted")}</SelectItem>
                      <SelectItem value="public">{copy("Public")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label htmlFor={`${account.id}-youtube-title`} className="text-sm text-muted-foreground">
                    {copy("Video title")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-youtube-title`}
                    placeholder={copy("YouTube video title")}
                    value={asString(accountOptions.title)}
                    maxLength={YOUTUBE_TITLE_MAX_LENGTH}
                    onChange={(e) => updateOption(account.id, "title", e.target.value || undefined)}
                    className="mt-1 border-border"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {copy("{{used, number}}/{{limit, number}}. If empty, the message is used.", {
                      used: asString(accountOptions.title).length,
                      limit: YOUTUBE_TITLE_MAX_LENGTH,
                    })}
                  </p>
                </div>

                <div>
                  <Label htmlFor={`${account.id}-youtube-description`} className="text-sm text-muted-foreground">
                    {copy("Video description")}{" "}
                  </Label>
                  <Textarea
                    id={`${account.id}-youtube-description`}
                    placeholder={copy("YouTube video description")}
                    value={asString(accountOptions.description)}
                    maxLength={YOUTUBE_DESCRIPTION_MAX_LENGTH}
                    onChange={(e) => updateOption(account.id, "description", e.target.value || undefined)}
                    className="mt-1 min-h-24 border-border"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {copy("{{used, number}}/{{limit, number}}. If empty, the message is used.", {
                      used: asString(accountOptions.description).length,
                      limit: YOUTUBE_DESCRIPTION_MAX_LENGTH,
                    })}
                  </p>
                </div>

                <div>
                  <Label htmlFor={`${account.id}-tags`} className="text-sm text-muted-foreground">
                    {copy("Tags (optional)")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-tags`}
                    placeholder={copy("education, tutorial, howto (comma separated)")}
                    value={asStringArray(accountOptions.tags).join(", ")}
                    onChange={(e) =>
                      updateOption(
                        account.id,
                        "tags",
                        e.target.value
                          .split(",")
                          .map((tag) => tag.trim())
                          .filter(Boolean),
                      )
                    }
                    className="mt-1 border-border"
                  />
                  <p className="text-xs text-muted-foreground mt-1">{copy("Separate tags with commas")}</p>
                </div>

                <div>
                  <Label htmlFor={`${account.id}-categoryId`} className="text-sm text-muted-foreground">
                    {copy("Category ID (optional)")}{" "}
                  </Label>
                  <Select
                    value={asString(accountOptions.categoryId) || undefined}
                    onValueChange={(value) =>
                      updateOption(account.id, "categoryId", value === "none" ? undefined : value)
                    }>
                    <SelectTrigger id={`${account.id}-categoryId`} className="mt-1 border-border">
                      <SelectValue placeholder={copy("Select category (optional)")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{copy("None")}</SelectItem>
                      <SelectItem value="1">{copy("Film & Animation")}</SelectItem>
                      <SelectItem value="2">{copy("Autos & Vehicles")}</SelectItem>
                      <SelectItem value="10">{copy("Music")}</SelectItem>
                      <SelectItem value="15">{copy("Pets & Animals")}</SelectItem>
                      <SelectItem value="17">{copy("Sports")}</SelectItem>
                      <SelectItem value="19">{copy("Travel & Events")}</SelectItem>
                      <SelectItem value="20">{copy("Gaming")}</SelectItem>
                      <SelectItem value="22">{copy("People & Blogs")}</SelectItem>
                      <SelectItem value="23">{copy("Comedy")}</SelectItem>
                      <SelectItem value="24">{copy("Entertainment")}</SelectItem>
                      <SelectItem value="25">{copy("News & Politics")}</SelectItem>
                      <SelectItem value="26">{copy("Howto & Style")}</SelectItem>
                      <SelectItem value="27">{copy("Education")}</SelectItem>
                      <SelectItem value="28">{copy("Science & Technology")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="text-sm text-muted-foreground">
                  <p>
                    {copy(
                      "Playlist assignment is temporarily unavailable. Add your video to a playlist in YouTube Studio after publishing.",
                    )}{" "}
                  </p>
                  {Boolean(accountOptions.playlistId) && (
                    <div className="mt-2 space-y-2">
                      <p role="alert">{copy("Remove the saved playlist option before publishing this post.")}</p>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => updateOption(account.id, "playlistId", undefined)}>
                        {copy("Remove playlist")}{" "}
                      </Button>
                    </div>
                  )}
                </div>

                <div>
                  <Label htmlFor={`${account.id}-thumbnail`} className="text-sm text-muted-foreground">
                    {copy("Custom thumbnail (optional)")}{" "}
                  </Label>
                  <input
                    id={`${account.id}-thumbnail`}
                    ref={(node) => {
                      thumbnailInputRefs.current[account.id] = node;
                    }}
                    type="file"
                    accept="image/jpeg,image/png"
                    className="hidden"
                    onChange={(event) => {
                      void handleThumbnailFile(account.id, event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                  {thumbnailUrl ? (
                    <div className="mt-2 flex items-center gap-3 rounded-lg border border-border bg-secondary/40 p-2">
                      <div className="h-16 w-28 overflow-hidden rounded-md bg-muted">
                        <img
                          src={thumbnailUrl}
                          alt={copy("YouTube custom thumbnail")}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs text-muted-foreground">{thumbnailUrl}</p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 w-8 p-0"
                        onClick={() => updateOption(account.id, "thumbnailUrl", undefined)}>
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-2 gap-2"
                    disabled={thumbnailUploading || !allowThumbnailUpload}
                    onClick={() => thumbnailInputRefs.current[account.id]?.click()}>
                    {thumbnailUploading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ImageIcon className="h-4 w-4" />
                    )}
                    {thumbnailUploading
                      ? copy("Uploading...")
                      : thumbnailUrl
                        ? copy("Replace thumbnail")
                        : copy("Upload thumbnail")}
                  </Button>
                  <p className="text-xs text-muted-foreground mt-1">
                    {copy(
                      "Upload a JPG or PNG image, up to 2MB. This overrides the generated video preview for YouTube.",
                    )}{" "}
                  </p>
                  {thumbnailError ? <p className="text-xs text-destructive mt-1">{thumbnailError}</p> : null}
                </div>

                <div className="flex items-center space-x-2">
                  <Checkbox
                    id={`${account.id}-madeForKids`}
                    checked={asBoolean(accountOptions.selfDeclaredMadeForKids, false)}
                    onCheckedChange={(checked) => updateOption(account.id, "selfDeclaredMadeForKids", checked === true)}
                  />
                  <div>
                    <Label htmlFor={`${account.id}-madeForKids`} className="text-sm cursor-pointer">
                      {copy("Made for kids")}{" "}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {copy("Declare if this video is made for children")}
                    </p>
                  </div>
                </div>

                <div>
                  <Label htmlFor={`${account.id}-publishAt`} className="text-sm text-muted-foreground">
                    {copy("Schedule Publication (optional)")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-publishAt`}
                    type="datetime-local"
                    value={
                      asString(accountOptions.publishAt)
                        ? new Date(asString(accountOptions.publishAt)).toISOString().slice(0, 16)
                        : ""
                    }
                    onChange={(e) =>
                      updateOption(
                        account.id,
                        "publishAt",
                        e.target.value ? new Date(e.target.value).toISOString() : undefined,
                      )
                    }
                    className="mt-1 border-border"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {copy("Schedule video for future publication on YouTube")}
                  </p>
                </div>
              </>
            )}

            {/* TikTok Options */}
            {platformId === "tiktok" && (
              <>
                <div className="rounded-lg border border-border bg-secondary/30 p-3 text-sm">
                  <div className="flex items-center gap-3">
                    {tiktokInfo?.creatorAvatarUrl ? (
                      <img
                        src={tiktokInfo.creatorAvatarUrl}
                        alt=""
                        className="h-9 w-9 rounded-full border border-border object-cover"
                      />
                    ) : (
                      <div className="h-9 w-9 rounded-full border border-border bg-background" />
                    )}
                    <div className="min-w-0">
                      <p className="font-medium text-foreground truncate">
                        {tiktokInfo?.creatorNickname || getAccountDisplayName(account)}
                      </p>
                      <p className="text-xs text-muted-foreground truncate">
                        {tiktokInfo?.creatorUsername
                          ? `@${tiktokInfo.creatorUsername.replace(/^@/, "")}`
                          : remoteOptionsUnavailable
                            ? copy("Reconnect required")
                            : copy("Checking TikTok account")}
                      </p>
                    </div>
                  </div>
                  {tiktokInfo?.maxVideoPostDurationSec ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {copy("Video limit for this creator: {{duration}}", {
                        duration: new Intl.NumberFormat(locale, { style: "unit", unit: "second" }).format(
                          tiktokInfo.maxVideoPostDurationSec ?? 0,
                        ),
                      })}
                    </p>
                  ) : null}
                </div>

                {tiktokBlockingReasons.length > 0 && (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-muted-foreground space-y-1">
                    {tiktokBlockingReasons.map((reason) => (
                      <p key={reason}>{reason}</p>
                    ))}
                  </div>
                )}

                <div>
                  <Label htmlFor={`${account.id}-publishMode`} className="text-sm text-muted-foreground">
                    {copy("Publish Mode")}{" "}
                  </Label>
                  <Select
                    value={asString(accountOptions.publishMode) || "public"}
                    onValueChange={(value) =>
                      updateOptions(account.id, {
                        publishMode: value,
                        ...(value === "draft" ? { autoAddMusic: false } : {}),
                      })
                    }>
                    <SelectTrigger id={`${account.id}-publishMode`} className="mt-1 border-border">
                      <SelectValue placeholder={copy("Select publish mode")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="public">{copy("Publish Immediately")}</SelectItem>
                      <SelectItem value="draft">{copy("Upload to TikTok inbox")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground mt-1">
                    {copy(
                      "Upload to TikTok inbox to add music and edit in TikTok before publishing manually. This is separate from saving a SimplePost draft.",
                    )}{" "}
                  </p>
                </div>

                <div>
                  <Label htmlFor={`${account.id}-tiktok-title`}>
                    {hasTikTokPhotoOnly ? copy("Title (optional, 90 characters)") : copy("Title (optional)")}
                  </Label>
                  <Input
                    id={`${account.id}-tiktok-title`}
                    value={asString(accountOptions.title)}
                    onChange={(e) => updateOption(account.id, "title", e.target.value)}
                    maxLength={hasTikTokPhotoOnly ? 90 : 2200}
                    placeholder={copy("Enter a TikTok title")}
                  />
                </div>
                {hasTikTokPhotoOnly && (
                  <>
                    <p className="text-xs text-muted-foreground">
                      {copy(
                        "Up to 35 JPEG or WebP photos, in attachment order. The post text becomes the photo description (up to 4,000 characters).",
                      )}{" "}
                    </p>
                    <div>
                      <Label htmlFor={`${account.id}-tiktok-description`}>
                        {copy("Photo description (optional override)")}
                      </Label>
                      <Textarea
                        id={`${account.id}-tiktok-description`}
                        value={asString(accountOptions.description)}
                        onChange={(e) => updateOption(account.id, "description", e.target.value)}
                        maxLength={4000}
                        placeholder={
                          accountOptions.description === undefined ? copy("Use the post text") : copy("No description")
                        }
                      />
                      <div className="mt-1 flex gap-3 text-xs">
                        <button
                          type="button"
                          className="text-muted-foreground underline"
                          onClick={() => updateOption(account.id, "description", undefined)}>
                          {copy("Use post text")}{" "}
                        </button>
                        <button
                          type="button"
                          className="text-muted-foreground underline"
                          onClick={() => updateOption(account.id, "description", "")}>
                          {copy("No description")}{" "}
                        </button>
                      </div>
                    </div>
                    <div>
                      <Label htmlFor={`${account.id}-tiktok-cover`}>{copy("Cover photo")}</Label>
                      <Select
                        value={String(accountOptions.photoCoverIndex ?? 0)}
                        onValueChange={(value) => updateOption(account.id, "photoCoverIndex", Number(value))}>
                        <SelectTrigger id={`${account.id}-tiktok-cover`}>
                          <SelectValue placeholder={copy("Choose cover photo")} />
                        </SelectTrigger>
                        <SelectContent>
                          {media.map((file, index) => (
                            <SelectItem key={file.id} value={String(index)}>
                              {copy("Photo {{index, number}}", { index: index + 1 })}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {accountOptions.publishMode !== "draft" && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <Switch
                            id={`${account.id}-autoAddMusic`}
                            checked={asBoolean(accountOptions.autoAddMusic, false)}
                            onCheckedChange={(checked) => updateOption(account.id, "autoAddMusic", checked)}
                          />
                          <Label htmlFor={`${account.id}-autoAddMusic`}>{copy("Automatically add music")}</Label>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {copy(
                            "TikTok chooses recommended music. To choose music yourself, upload to TikTok inbox instead.",
                          )}{" "}
                        </p>
                      </div>
                    )}
                  </>
                )}

                {(asString(accountOptions.publishMode) || "public") !== "draft" && (
                  <>
                    <div>
                      <Label htmlFor={`${account.id}-visibility`} className="text-sm text-muted-foreground">
                        {copy("Privacy Status")}{" "}
                      </Label>
                      <Select
                        value={tiktokPrivacyLevel}
                        onValueChange={(value) => {
                          const privacyLevel = value as TikTokPrivacyLevel;
                          updateOptions(account.id, {
                            privacyLevel,
                            visibility: undefined,
                          });
                        }}>
                        <SelectTrigger id={`${account.id}-visibility`} className="mt-1 border-border">
                          <SelectValue placeholder={copy("Select privacy status")} />
                        </SelectTrigger>
                        <SelectContent>
                          {(tiktokInfo?.privacyLevelOptions ?? []).map((privacyLevel) => (
                            <SelectItem
                              key={privacyLevel}
                              value={privacyLevel}
                              disabled={tiktokDiscloseBrandedContent && privacyLevel === "SELF_ONLY"}
                              title={
                                tiktokDiscloseBrandedContent && privacyLevel === "SELF_ONLY"
                                  ? copy("Branded content visibility cannot be set to private.")
                                  : undefined
                              }>
                              {tiktokDiscloseBrandedContent && privacyLevel === "SELF_ONLY"
                                ? copy("{{privacy}} — not available for branded content", {
                                    privacy: privacyLabel(privacyLevel, copy),
                                  })
                                : privacyLabel(privacyLevel, copy)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground mt-1">
                        {copy("Options are loaded from TikTok creator info and must be selected manually.")}{" "}
                      </p>
                    </div>

                    <div className="space-y-3">
                      <div>
                        <p className="text-sm text-muted-foreground mb-2">{copy("Interaction Ability")}</p>
                        <p className="text-xs text-muted-foreground">
                          {copy(
                            "Turn on each interaction you want to allow. Disabled items are unavailable in TikTok settings.",
                          )}{" "}
                        </p>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Checkbox
                          id={`${account.id}-allowComment`}
                          checked={tiktokInfo?.commentDisabled ? false : asBoolean(accountOptions.allowComment, false)}
                          disabled={tiktokInfo?.commentDisabled}
                          onCheckedChange={(checked) => updateOption(account.id, "allowComment", checked === true)}
                        />
                        <Label
                          htmlFor={`${account.id}-allowComment`}
                          className={`text-sm ${tiktokInfo?.commentDisabled ? "text-muted-foreground" : "cursor-pointer"}`}>
                          {copy("Allow Comments")}{" "}
                        </Label>
                      </div>

                      {!hasTikTokPhotoOnly && (
                        <div className="flex items-center space-x-2">
                          <Checkbox
                            id={`${account.id}-allowDuet`}
                            checked={tiktokInfo?.duetDisabled ? false : asBoolean(accountOptions.allowDuet, false)}
                            disabled={tiktokInfo?.duetDisabled}
                            onCheckedChange={(checked) => updateOption(account.id, "allowDuet", checked === true)}
                          />
                          <Label
                            htmlFor={`${account.id}-allowDuet`}
                            className={`text-sm ${tiktokInfo?.duetDisabled ? "text-muted-foreground" : "cursor-pointer"}`}>
                            {copy("Allow Duets")}{" "}
                          </Label>
                        </div>
                      )}

                      {!hasTikTokPhotoOnly && (
                        <div className="flex items-center space-x-2">
                          <Checkbox
                            id={`${account.id}-allowStitch`}
                            checked={tiktokInfo?.stitchDisabled ? false : asBoolean(accountOptions.allowStitch, false)}
                            disabled={tiktokInfo?.stitchDisabled}
                            onCheckedChange={(checked) => updateOption(account.id, "allowStitch", checked === true)}
                          />
                          <Label
                            htmlFor={`${account.id}-allowStitch`}
                            className={`text-sm ${tiktokInfo?.stitchDisabled ? "text-muted-foreground" : "cursor-pointer"}`}>
                            {copy("Allow Stitch")}{" "}
                          </Label>
                        </div>
                      )}
                    </div>

                    <div className="space-y-3 rounded-lg border border-border p-3">
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <Label htmlFor={`${account.id}-commercialContentDisclosure`} className="text-sm">
                            {copy("Content Disclosure Setting")}{" "}
                          </Label>
                          <p className="text-xs text-muted-foreground mt-1">
                            {copy("Indicate whether this content promotes yourself, a brand, product or service.")}{" "}
                          </p>
                        </div>
                        <Switch
                          id={`${account.id}-commercialContentDisclosure`}
                          checked={tiktokCommercialDisclosure}
                          onCheckedChange={(checked) =>
                            updateOptions(account.id, {
                              commercialContentDisclosure: checked,
                              discloseYourBrand: checked ? accountOptions.discloseYourBrand : undefined,
                              discloseBrandedContent: checked ? accountOptions.discloseBrandedContent : undefined,
                            })
                          }
                        />
                      </div>

                      {tiktokCommercialDisclosure && (
                        <div className="space-y-3">
                          <div className="flex items-center space-x-2">
                            <Checkbox
                              id={`${account.id}-discloseYourBrand`}
                              checked={tiktokDiscloseYourBrand}
                              onCheckedChange={(checked) =>
                                updateOption(account.id, "discloseYourBrand", checked === true)
                              }
                            />
                            <Label htmlFor={`${account.id}-discloseYourBrand`} className="text-sm cursor-pointer">
                              {copy("Your brand")}{" "}
                            </Label>
                          </div>
                          {tiktokDiscloseYourBrand && (
                            <p className="text-xs text-muted-foreground">
                              {copy("Your photo/video will be labeled as 'Promotional content'")}{" "}
                            </p>
                          )}

                          <div className="flex items-center space-x-2">
                            <Checkbox
                              id={`${account.id}-discloseBrandedContent`}
                              checked={tiktokDiscloseBrandedContent}
                              onCheckedChange={(checked) => {
                                const nextChecked = checked === true;
                                updateOptions(account.id, {
                                  discloseBrandedContent: nextChecked,
                                  privacyLevel:
                                    nextChecked && tiktokPrivacyLevel === "SELF_ONLY" ? undefined : tiktokPrivacyLevel,
                                });
                              }}
                            />
                            <Label htmlFor={`${account.id}-discloseBrandedContent`} className="text-sm cursor-pointer">
                              {copy("Branded content")}{" "}
                            </Label>
                          </div>
                          {tiktokDiscloseBrandedContent && (
                            <p className="text-xs text-muted-foreground">
                              {copy("Your photo/video will be labeled as 'Paid partnership'")}{" "}
                            </p>
                          )}
                          {!tiktokDiscloseYourBrand && !tiktokDiscloseBrandedContent && (
                            <p
                              className="text-xs text-destructive"
                              title={copy(
                                "You need to indicate if your content promotes yourself, a third party, or both.",
                              )}>
                              {copy(
                                "You need to indicate if your content promotes yourself, a third party, or both.",
                              )}{" "}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </>
            )}

            {/* Facebook Options */}
            {account.platform === "facebook" && (
              <div>
                <Label htmlFor={`${account.id}-publishAt`} className="text-sm text-muted-foreground">
                  {copy("Schedule Publication (optional)")}{" "}
                </Label>
                <Input
                  id={`${account.id}-publishAt`}
                  type="datetime-local"
                  value={
                    asString(accountOptions.publishAt)
                      ? new Date(asString(accountOptions.publishAt)).toISOString().slice(0, 16)
                      : ""
                  }
                  onChange={(e) =>
                    updateOption(
                      account.id,
                      "publishAt",
                      e.target.value ? new Date(e.target.value).toISOString() : undefined,
                    )
                  }
                  className="mt-1 border-border"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  {copy("Schedule post for future publication on Facebook")}
                </p>
              </div>
            )}

            {/* Instagram - No additional options needed */}
            {account.platform === "instagram" && (
              <p className="text-xs text-muted-foreground">
                {copy("No additional options required. Media and captions will be posted as configured above.")}{" "}
              </p>
            )}

            {/* Bluesky - No additional options needed */}
            {account.platform === "bluesky" && (
              <p className="text-xs text-muted-foreground">
                {copy(
                  "Post text, up to 4 images, or one MP4 video (300 MB, 10 minutes). Images and video cannot be mixed.",
                )}{" "}
              </p>
            )}

            {/* Threads - No additional options needed */}
            {account.platform === "threads" && (
              <p className="text-xs text-muted-foreground">
                {copy("No additional options required for Threads posts.")}
              </p>
            )}

            {/* LinkedIn Options */}
            {account.platform === "linkedin" && (
              <div>
                <Label htmlFor={`${account.id}-linkedin-visibility`} className="text-sm text-muted-foreground">
                  {copy("Visibility")}{" "}
                </Label>
                <Select
                  value={asString(accountOptions.visibility) || "PUBLIC"}
                  onValueChange={(value) => updateOption(account.id, "visibility", value as "PUBLIC" | "CONNECTIONS")}>
                  <SelectTrigger id={`${account.id}-linkedin-visibility`} className="mt-1 border-border">
                    <SelectValue placeholder={copy("Select visibility")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PUBLIC">{copy("Public")}</SelectItem>
                    <SelectItem value="CONNECTIONS">{copy("Connections Only")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Pinterest Options */}
            {account.platform === "pinterest" && (
              <div className="space-y-3">
                <div>
                  <Label htmlFor={`${account.id}-pinterest-boardId`} className="text-sm text-muted-foreground">
                    {copy("Board")}{" "}
                  </Label>
                  {remoteOptionsUnavailable ? (
                    <div className="mt-1 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-muted-foreground">
                      {reconnectNotice}
                    </div>
                  ) : boardsLoading[account.id] ? (
                    <div className="mt-1 text-sm text-muted-foreground">{copy("Loading boards...")}</div>
                  ) : boardsError[account.id] ? (
                    <div className="mt-1 space-y-2">
                      <p className="text-sm text-destructive">{boardsError[account.id]}</p>
                      <Input
                        id={`${account.id}-pinterest-boardId`}
                        placeholder={copy("Enter board ID manually")}
                        value={asString(accountOptions.boardId)}
                        onChange={(e) => updateOption(account.id, "boardId", e.target.value)}
                        className="border-border"
                      />
                    </div>
                  ) : pinterestBoards[account.id]?.length ? (
                    <Select
                      value={asString(accountOptions.boardId) || undefined}
                      onValueChange={(value) => updateOption(account.id, "boardId", value)}>
                      <SelectTrigger id={`${account.id}-pinterest-boardId`} className="mt-1 border-border">
                        <SelectValue placeholder={copy("Select a board")} />
                      </SelectTrigger>
                      <SelectContent>
                        {pinterestBoards[account.id].map((board) => (
                          <SelectItem key={board.id} value={board.id}>
                            {board.name} {board.pinCount > 0 && copy("({{count}} pins)", { count: board.pinCount })}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="mt-1 space-y-2">
                      <p className="text-sm text-muted-foreground">
                        {copy("No boards found. Create a board on Pinterest first.")}{" "}
                      </p>
                      <Input
                        id={`${account.id}-pinterest-boardId`}
                        placeholder={copy("Or enter board ID manually")}
                        value={asString(accountOptions.boardId)}
                        onChange={(e) => updateOption(account.id, "boardId", e.target.value)}
                        className="border-border"
                      />
                    </div>
                  )}
                </div>
                <div>
                  <Label htmlFor={`${account.id}-pinterest-title`} className="text-sm text-muted-foreground">
                    {copy("Title (optional)")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-pinterest-title`}
                    placeholder={copy("Pin title")}
                    value={asString(accountOptions.title)}
                    onChange={(e) => updateOption(account.id, "title", e.target.value || undefined)}
                    className="mt-1 border-border"
                  />
                </div>
                <div>
                  <Label htmlFor={`${account.id}-pinterest-description`} className="text-sm text-muted-foreground">
                    {copy("Description (optional)")}{" "}
                  </Label>
                  <Textarea
                    id={`${account.id}-pinterest-description`}
                    placeholder={copy("Describe your pin")}
                    value={asString(accountOptions.description)}
                    onChange={(e) => updateOption(account.id, "description", e.target.value || undefined)}
                    className="mt-1 border-border"
                  />
                </div>
                <div>
                  <Label htmlFor={`${account.id}-pinterest-link`} className="text-sm text-muted-foreground">
                    {copy("Destination Link (optional)")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-pinterest-link`}
                    placeholder="https://example.com"
                    value={asString(accountOptions.link)}
                    onChange={(e) => updateOption(account.id, "link", e.target.value || undefined)}
                    className="mt-1 border-border"
                  />
                </div>
                <div>
                  <Label htmlFor={`${account.id}-pinterest-altText`} className="text-sm text-muted-foreground">
                    {copy("Alt Text (optional)")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-pinterest-altText`}
                    placeholder={copy("Describe the image for accessibility")}
                    value={asString(accountOptions.altText)}
                    onChange={(e) => updateOption(account.id, "altText", e.target.value || undefined)}
                    className="mt-1 border-border"
                  />
                </div>
              </div>
            )}

            {/* Telegram Options */}
            {account.platform === "telegram" && (
              <div>
                <Label htmlFor={`${account.id}-parseMode`} className="text-sm text-muted-foreground">
                  {copy("Parse Mode")}{" "}
                </Label>
                <Select
                  value={asString(accountOptions.parseMode) || "default"}
                  onValueChange={(value) =>
                    updateOption(account.id, "parseMode", value === "default" ? undefined : value)
                  }>
                  <SelectTrigger id={`${account.id}-parseMode`} className="mt-1 border-border">
                    <SelectValue placeholder={copy("Select parse mode")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="default">{copy("Default")}</SelectItem>
                    <SelectItem value="HTML">HTML</SelectItem>
                    <SelectItem value="Markdown">Markdown</SelectItem>
                    <SelectItem value="MarkdownV2">MarkdownV2</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">
                  {copy("Choose how Telegram should parse your message")}
                </p>
              </div>
            )}

            {account.platform === "lemmy" && (
              <LemmyOptions
                id={account.id}
                options={accountOptions}
                update={(key, value) => updateOption(account.id, key, value)}
              />
            )}
            {/* Discourse */}
            {(account.platform === "github" || account.platform === "discourse") && (
              <div className="space-y-3">
                <div>
                  <Label htmlFor={`${account.id}-discourse-title`} className="text-sm text-muted-foreground">
                    {copy("Article title (optional)")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-discourse-title`}
                    placeholder={copy("My article title")}
                    value={asString(accountOptions.title)}
                    onChange={(event) => updateOption(account.id, "title", event.target.value || undefined)}
                    className="mt-1 border-border"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {copy("Defaults to the first Markdown heading or line")}
                  </p>
                </div>
              </div>
            )}
            {account.platform === "steem" && (
              <SteemFields
                key={account.id}
                id={account.id}
                title={asString(accountOptions.title)}
                tags={asStringArray(accountOptions.tags)}
                onChange={(key, value) => updateOption(account.id, key, value)}
              />
            )}
            {account.platform === "wordpress" && (
              <WordPressFields
                key={account.id}
                id={account.id}
                title={asString(accountOptions.title)}
                tags={asStringArray(accountOptions.tags)}
                onChange={(key, value) => updateOption(account.id, key, value)}
              />
            )}
            {account.platform === "hive" && (
              <HiveFields
                key={account.id}
                id={account.id}
                title={asString(accountOptions.title)}
                tags={asStringArray(accountOptions.tags)}
                onChange={(key, value) => updateOption(account.id, key, value)}
              />
            )}
            {account.platform === "mastodon" && (
              <MastodonOptions
                id={account.id}
                options={accountOptions}
                update={(key, value) => updateOption(account.id, key, value)}
              />
            )}
            {account.platform === "misskey" && (
              <MisskeyOptions
                id={account.id}
                options={accountOptions}
                update={(key, value) => updateOption(account.id, key, value)}
              />
            )}

            {/* DEV/Forem Options */}
            {account.platform === "forem" && (
              <div className="space-y-3">
                <div>
                  <Label htmlFor={`${account.id}-forem-title`} className="text-sm text-muted-foreground">
                    {copy("Article title (optional)")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-forem-title`}
                    placeholder={copy("My article title")}
                    value={asString(accountOptions.title)}
                    onChange={(event) => updateOption(account.id, "title", event.target.value || undefined)}
                    className="mt-1 border-border"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {copy("Defaults to the first Markdown heading or line")}
                  </p>
                </div>
                <div>
                  <Label htmlFor={`${account.id}-forem-tags`} className="text-sm text-muted-foreground">
                    {copy("Tags (optional)")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-forem-tags`}
                    placeholder={copy("typescript, opensource (comma separated, max 4)")}
                    value={asStringArray(accountOptions.tags).join(", ")}
                    onChange={(event) => {
                      const tags = event.target.value
                        .split(",")
                        .map((tag) => tag.trim())
                        .filter(Boolean);
                      updateOption(account.id, "tags", tags.length > 0 ? tags : undefined);
                    }}
                    className="mt-1 border-border"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {copy("Forem allows up to four tags per article")}
                  </p>
                </div>
                <div>
                  <Label htmlFor={`${account.id}-forem-canonicalUrl`} className="text-sm text-muted-foreground">
                    {copy("Canonical URL (optional)")}{" "}
                  </Label>
                  <Input
                    id={`${account.id}-forem-canonicalUrl`}
                    placeholder="https://myblog.example/original-post"
                    value={asString(accountOptions.canonicalUrl)}
                    onChange={(event) => updateOption(account.id, "canonicalUrl", event.target.value || undefined)}
                    className="mt-1 border-border"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    {copy("Point at the original when cross-posting")}
                  </p>
                </div>
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id={`${account.id}-forem-published`}
                    checked={accountOptions.published !== false}
                    onCheckedChange={(checked) =>
                      updateOption(account.id, "published", checked === true ? undefined : false)
                    }
                  />
                  <div>
                    <Label htmlFor={`${account.id}-forem-published`} className="text-sm cursor-pointer">
                      {copy("Publish immediately")}{" "}
                    </Label>
                    <p className="text-xs text-muted-foreground">{copy("Uncheck to save the article as a draft")}</p>
                  </div>
                </div>
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}
