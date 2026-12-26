"use client";

import { useEffect, useMemo, useState } from "react";

import { type PostPreviewData, type PreviewMedia } from "@simple-post/preview-react";
import { isQuoteCapablePlatform } from "@simple-post/sdk/platform-names";
import { FileText } from "lucide-react";

import { normalizePlatformId, getAccountDisplayName, getPlatformById } from "@/components/visual/platforms";
import { PreviewSwitcher } from "@/components/visual/preview-switcher";
import { LinkedInPdfCarouselPreview } from "@/features/platform-preview/linkedin-pdf-carousel-preview";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { normalizePreviewPlatform, type PreviewPlatform } from "@/lib/platform-preview";
import type { AccountOptionsMap, ConnectedAccount, MediaFile, SocialPost, ThreadSegment } from "@/types";

type PreviewAccount = Pick<
  ConnectedAccount,
  "id" | "platform" | "username" | "displayName" | "profilePicture" | "email" | "platformAccountId"
> &
  Partial<Pick<ConnectedAccount, "updatedAt">>;

interface PlatformPostPreviewProps {
  activePlatform?: PreviewPlatform;
  /** Account-level selection also shows separate previews for accounts on the same platform. */
  byAccount?: boolean;
  activeAccountId?: string;
  onAccountChange?: (accountId: string) => void;
  onPlatformChange?: (platform: PreviewPlatform) => void;
  message: string;
  media: MediaFile[];
  selectedAccounts: PreviewAccount[];
  showSavedContentWithoutPreview?: boolean;
  accountOptions?: AccountOptionsMap;
  accountOverrides?: PreviewAccountOverridesMap;
  thread?: ThreadSegment[];
  /** When the post goes out, shown as the post's timestamp. Defaults to now. */
  previewDate?: Date | null;
  /** The post this one quotes, with the accounts it may have gone out on. */
  quote?: { post: SocialPost | null | undefined; accounts: PreviewAccount[] };
  accountSchedules?: { accountId: string; scheduledFor: Date | string }[];
  platformTimes?: Record<string, string>;
  /** Whether the user has the BIGBANG feature for LinkedIn PDF carousel previews. */
  pdfPreviewEnabled?: boolean;
}

interface PreviewAccountOverride {
  enabled?: boolean;
  message?: string;
  media?: MediaFile[];
  thread?: ThreadSegment[];
}

type PreviewAccountOverridesMap = Record<string, PreviewAccountOverride>;

interface PlatformAccount {
  platform: PreviewPlatform;
  account: PreviewAccount;
}

// Preview renderers include a shadow DOM, so parent onError handlers cannot
// catch their failed images. Only give them a photo the browser could load.
export function usePreviewPhoto(account?: PreviewAccount, platform?: string) {
  const [loaded, setLoaded] = useState<string>();
  const proxy =
    account?.updatedAt &&
    platform &&
    ["linkedin", "threads", "x", "instagram", "facebook", "tiktok"].includes(platform);
  const src = proxy
    ? `/api/v1/accounts/${encodeURIComponent(account.id)}/avatar?v=${encodeURIComponent(String(account.updatedAt))}`
    : account?.profilePicture;
  useEffect(() => {
    if (!src) return;
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    const ready = () => setLoaded(src);
    image.addEventListener("load", ready);
    image.src = src;
    return () => {
      image.removeEventListener("load", ready);
    };
  }, [src]);
  if (src && loaded === src) return src;
  const initial =
    (account?.displayName || account?.username || platform || "").match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? "S";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="32" fill="#354868"/><text x="32" y="43" text-anchor="middle" fill="white" font-family="system-ui,sans-serif" font-weight="600" font-size="32">${initial}</text></svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

function firstLinkHost(text: string): string | undefined {
  const link = /https?:\/\/[^\s<>"]+/i.exec(text)?.[0];
  return link && URL.canParse(link) ? new URL(link).hostname.replace(/^www\./, "") : undefined;
}

/** What the quoted post says on this account. */
function quotedContent(post: SocialPost, accountId: string) {
  const custom = post.accountOverrides?.[accountId];
  return { message: custom?.message ?? post.message, media: toPreviewMedia(custom?.media ?? post.media) };
}

function toPreviewMedia(media: MediaFile[]): PreviewMedia[] {
  return media
    .filter((file): file is MediaFile & { type: "image" | "video" } => file.type === "image" || file.type === "video")
    .map((file) => ({
      id: file.id,
      type: file.type,
      url: file.url,
      thumbnailUrl: file.thumbnailUrl,
      filename: file.filename,
      alt: file.altText?.trim() || undefined,
    }));
}

function SavedPostSegment({ message, media }: { message: string; media?: MediaFile[] }) {
  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4">
      {message && (
        <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
          {message}
        </p>
      )}
      {media?.map((file) => {
        if (file.type === "video") {
          return (
            <video
              key={file.id}
              className="max-h-96 max-w-full rounded-lg"
              src={file.url}
              poster={file.thumbnailUrl}
              aria-label={file.filename}
              preload="metadata"
              controls
              playsInline
            />
          );
        }
        if (file.type === "document") {
          return (
            <div key={file.id} className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
              {file.thumbnailUrl ? (
                <img
                  src={file.thumbnailUrl}
                  alt={file.title || file.filename}
                  className="h-14 w-12 shrink-0 rounded object-cover"
                />
              ) : (
                <div className="flex h-14 w-12 shrink-0 items-center justify-center rounded bg-muted">
                  <FileText className="h-6 w-6 text-muted-foreground" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{file.title || file.filename.replace(/\.pdf$/i, "")}</p>
                <p className="truncate text-xs text-muted-foreground">{file.filename}</p>
              </div>
            </div>
          );
        }
        return (
          <img
            key={file.id}
            className="max-h-96 max-w-full rounded-lg object-contain"
            src={file.url}
            alt={file.altText?.trim() || file.filename}
            loading="lazy"
          />
        );
      })}
    </div>
  );
}

/**
 * Live preview of the composed post as it will appear on each selected
 * platform. Rendering is delegated to `@simple-post/preview-react`; this
 * component owns platform selection, per-account overrides, and the frame
 * around the render.
 */
export function PlatformPostPreview({
  activePlatform,
  byAccount,
  activeAccountId,
  onAccountChange,
  onPlatformChange,
  message,
  media,
  selectedAccounts,
  showSavedContentWithoutPreview = false,
  accountOptions = {},
  accountOverrides = {},
  thread = [],
  previewDate: publishDate,
  quote,
  accountSchedules,
  platformTimes,
  pdfPreviewEnabled = false,
}: PlatformPostPreviewProps) {
  const { copy } = useUiCopy();
  const { t } = useUiTranslation();
  const platformAccounts = useMemo<PlatformAccount[]>(() => {
    const seen = new Set<PreviewPlatform>();
    const result: PlatformAccount[] = [];
    for (const account of selectedAccounts) {
      const platform = normalizePreviewPlatform(account.platform);
      if (platform && (byAccount || !seen.has(platform))) {
        seen.add(platform);
        result.push({ platform, account });
      }
    }
    return result;
  }, [byAccount, selectedAccounts]);

  const [selectedPlatform, setSelectedPlatform] = useState<PreviewPlatform | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [now] = useState(() => new Date());

  const active =
    platformAccounts.find((entry) =>
      byAccount
        ? entry.account.id === (activeAccountId ?? selectedAccountId)
        : entry.platform === (activePlatform ?? selectedPlatform),
    ) ?? platformAccounts[0];
  const platform = active?.platform;
  const activeAccount = active?.account;
  const scheduled =
    activeAccount &&
    (accountSchedules?.find((row) => row.accountId === activeAccount.id)?.scheduledFor ??
      platformTimes?.[normalizePlatformId(activeAccount.platform)]);
  const previewDate = useMemo(() => {
    const date = scheduled ? new Date(scheduled) : null;
    return date && Number.isFinite(date.getTime()) ? date : (publishDate ?? now);
  }, [scheduled, publishDate, now]);
  const profilePicture = usePreviewPhoto(activeAccount, platform);
  const quotedPost = quote?.post;
  // A quote points at the source post on the same platform, preferably from the same account.
  const quotedAccounts =
    quotedPost && platform && isQuoteCapablePlatform(platform)
      ? (quote?.accounts ?? []).filter(
          (account) => quotedPost.accountIds.includes(account.id) && normalizePlatformId(account.platform) === platform,
        )
      : [];
  const quotedAccount = quotedAccounts.find((account) => account.id === activeAccount?.id) ?? quotedAccounts[0];
  const quotedPicture = usePreviewPhoto(quotedAccount, platform);
  const platformConfig = platform ? getPlatformById(platform) : undefined;

  const override = activeAccount ? accountOverrides[activeAccount.id] : undefined;
  const overrideEnabled = override ? (override.enabled ?? true) : false;
  const effectiveMessage = overrideEnabled && typeof override?.message === "string" ? override.message : message;
  const effectiveMedia = overrideEnabled && Array.isArray(override?.media) ? override.media : media;
  const effectiveThread = overrideEnabled && Array.isArray(override?.thread) ? override.thread : thread;
  const options = useMemo(
    () => (activeAccount ? accountOptions[activeAccount.id] : undefined) || {},
    [accountOptions, activeAccount],
  );

  const activeLinkedInDocument =
    pdfPreviewEnabled && platform === "linkedin" ? effectiveMedia.find((file) => file.type === "document") : undefined;

  const previewData = useMemo<PostPreviewData | undefined>(() => {
    if (!activeAccount || !platform) return undefined;
    return {
      platform,
      account: {
        id: activeAccount.id,
        platform,
        displayName: activeAccount.displayName || getAccountDisplayName(activeAccount),
        username: activeAccount.username,
        profilePicture,
      },
      message: options.placement === "story" ? "" : effectiveMessage,
      media: toPreviewMedia(effectiveMedia),
      options,
      thread: effectiveThread.map((segment) => ({
        message: segment.message,
        media: toPreviewMedia(segment.media || []),
      })),
      threadLayout: "expand",
      previewDate,
      ...(quotedPost &&
        quotedAccount && {
          quote: {
            account: {
              id: quotedAccount.id,
              platform,
              displayName: quotedAccount.displayName || getAccountDisplayName(quotedAccount),
              username: quotedAccount.username,
              profilePicture: quotedPicture,
            },
            ...quotedContent(quotedPost, quotedAccount.id),
            publishedAt: quotedPost.publishedAt ?? quotedPost.scheduledFor ?? undefined,
          },
        }),
    };
  }, [
    activeAccount,
    effectiveMedia,
    effectiveMessage,
    effectiveThread,
    options,
    platform,
    previewDate,
    profilePicture,
    quotedAccount,
    quotedPicture,
    quotedPost,
  ]);
  const cardHost =
    platform === "bluesky" && effectiveMedia.length === 0 && !quotedPost ? firstLinkHost(effectiveMessage) : undefined;

  if (!active && showSavedContentWithoutPreview) {
    return (
      <section className="space-y-3" aria-label={copy("Post")}>
        <SavedPostSegment message={message} media={media} />
        {thread.map((segment, index) => (
          <SavedPostSegment key={index} message={segment.message} media={segment.media} />
        ))}
      </section>
    );
  }

  return (
    <section className="space-y-3" aria-label={copy("Post preview")}>
      <div className="flex items-center justify-between">
        <div className="section-kicker">
          <span className="section-kicker-dot" />
          <span className="section-kicker-label">{copy("Platform preview")}</span>
        </div>
        {platformConfig ? (
          <span className="text-xs font-medium text-muted-foreground">
            {platformConfig.name}
            {options.placement === "story"
              ? ` · ${copy("Story only")}`
              : options.placement === "both"
                ? ` · ${
                    platform === "instagram"
                      ? copy(
                          effectiveMedia.length > 0 && effectiveMedia.every((item) => item.type === "image")
                            ? "Feed and Story"
                            : "Reel and Story",
                        )
                      : copy("Page video and Story")
                  }`
                : ""}
          </span>
        ) : null}
      </div>

      {(options.placement === "story" || options.placement === "both") && (
        <p className="text-sm text-muted-foreground">{copy("Story preview unavailable")}</p>
      )}
      <PreviewSwitcher
        items={platformAccounts.map((entry) => ({
          id: byAccount ? entry.account.id : entry.platform,
          platform: entry.platform,
          platformLabel: getPlatformById(entry.platform)?.name ?? entry.platform,
          accountLabel: getAccountDisplayName(entry.account),
          accessibleLabel: byAccount
            ? t("previewAccount", {
                platform: getPlatformById(entry.platform)?.name ?? entry.platform,
                account: entry.account.displayName || getAccountDisplayName(entry.account),
              })
            : copy("Preview {{platform}}", {
                platform: getPlatformById(entry.platform)?.name ?? entry.platform,
              }),
          data: entry === active ? previewData : undefined,
          customPreview:
            entry === active && activeAccount && activeLinkedInDocument ? (
              <LinkedInPdfCarouselPreview
                account={{
                  displayName: activeAccount.displayName || getAccountDisplayName(activeAccount),
                  profilePicture,
                }}
                message={effectiveMessage}
                document={activeLinkedInDocument}
                documentTitle={typeof options.title === "string" ? options.title : undefined}
              />
            ) : undefined,
        }))}
        selectedId={(byAccount ? activeAccount?.id : platform) ?? null}
        onSelect={(id) => {
          if (byAccount) {
            setSelectedAccountId(id);
            onAccountChange?.(id);
            return;
          }
          const platform = id as PreviewPlatform;
          setSelectedPlatform(platform);
          onPlatformChange?.(platform);
        }}
      />
      {cardHost && (
        <p className="text-xs text-muted-foreground">
          {copy("Bluesky adds a link card for {{host}} when the page allows it.", { host: cardHost })}
        </p>
      )}
    </section>
  );
}
