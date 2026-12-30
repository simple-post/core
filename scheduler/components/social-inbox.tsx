"use client";

import { createContext, useContext, useRef, useState, type FormEvent } from "react";

import { type InfiniteData, keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowUpRight, Eye, Heart, MessageSquare, RefreshCw } from "lucide-react";

import { PlatformFilter } from "@/components/platform-filter";
import { PlatformIconBadge } from "@/components/platform-icons";
import { PlatformSupportCaption, PlatformSupportPanel } from "@/components/platform-support";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getPlatformById } from "@/components/visual/platforms";
import { SectionLink as Link } from "@/components/visual/section-link";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { PlatformPostPreview } from "@/features/platform-preview/platform-post-preview";
import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { PlatformSupport } from "@/lib/platform-support";
import type { SocialInbox as InboxPage, SocialInboxItem } from "@/lib/social/activity";
import { cn } from "@/lib/utils";

import { InboxMonitors } from "./inbox-monitors";
import { CommentTools, PageComments, RemoveStory } from "./meta-engagement";

const base = "/api/v1/social";

async function inboxRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "The inbox request failed.");
  return data as T;
}

function platformLabel(platform: string) {
  return getPlatformById(platform)?.name ?? platform;
}

function jsonPost(body: unknown): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

type Receipt = { status: string; errorMessage?: string };
type InboxFilters = { platforms: string[]; needsReply: boolean; cursor?: string };
type InboxRefresh = { automatic?: boolean; reset?: boolean; platforms?: string[] };
type InboxRefreshResult = { newItems?: number };

export const InboxTransport = createContext<{
  list: (filters: InboxFilters) => Promise<InboxPage & { canManage?: boolean }>;
  refresh: (input: InboxRefresh) => Promise<InboxRefreshResult>;
  reply: (itemId: string, input: { body: string; idempotencyKey: string }) => Promise<Receipt>;
  like: (itemId: string) => Promise<Receipt>;
} | null>(null);

function InboxRow({
  item,
  workspaceId,
  canManage,
  showAccount,
  refresh,
  onLiked,
  needsReply,
  focusNext,
}: {
  item: SocialInboxItem;
  workspaceId?: string;
  canManage: boolean;
  showAccount: boolean;
  refresh: () => Promise<unknown>;
  onLiked: (itemId: string) => void;
  needsReply: boolean;
  focusNext: () => void;
}) {
  const { copy, locale } = useUiCopy();
  const transport = useContext(InboxTransport);
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [replyKey, setReplyKey] = useState<string>();
  const [replying, setReplying] = useState(false);
  const [liking, setLiking] = useState(false);
  const [replyFeedback, setReplyFeedback] = useState<string>();
  const [likeFeedback, setLikeFeedback] = useState<string>();
  const [sent, setSent] = useState<string>();
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const [showSentReply, setShowSentReply] = useState(false);
  const author =
    item.author?.name ||
    item.author?.username ||
    (item.kind === "story_reply" ? copy("Instagram viewer") : copy("Unknown author"));
  const kind =
    item.kind === "story_reply"
      ? copy("Story reply")
      : item.kind === "mention"
        ? copy("Account mention")
        : item.kind === "tag"
          ? copy("Account tag")
          : item.kind === "quote"
            ? copy("Quote post")
            : item.kind === "reply"
              ? copy("Reply")
              : copy("Comment");
  const replyState = sent ? "sent" : item.reply?.status;
  const privateReply = item.kind === "story_reply";
  const media = item.sourcePreview?.media[0];
  const thumbnail = media?.thumbnailUrl || (media?.type === "image" ? media.url : undefined);
  const scope = { accountId: item.accountId, workspaceId };
  const onPost = !!item.postId && (item.kind === "comment" || item.kind === "reply");
  const manageable = canManage && !transport && onPost;
  const isLiked = item.liked || liking;
  const likeError = isLiked ? undefined : (likeFeedback ?? item.likeError);
  const blocked = replyState === "pending" || replyState === "uncertain";
  const hasNativeItemLink = item.nativeUrl && item.nativeUrl !== item.sourceUrl;
  const actionUrl = `${base}/items/${encodeURIComponent(item.id)}`;

  async function replyToItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim() || replying) return;
    const stay = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "stay";
    const key = replyKey ?? crypto.randomUUID();
    setReplyKey(key);
    setReplying(true);
    setReplyFeedback(undefined);
    try {
      const input = { body, idempotencyKey: key };
      const receipt = transport
        ? await transport.reply(item.id, input)
        : await inboxRequest<Receipt>(workspaceHref(`${actionUrl}/reply`, workspaceId), jsonPost(input));
      if (receipt.status === "sent") {
        setSent(body.trim());
        setShowSentReply(stay);
        setOpen(false);
        setBody("");
        setReplyKey(undefined);
        if (!stay) focusNext();
        // Leave the confirmed receipt in view until the user refreshes the unanswered list.
        if (stay && needsReply) return;
      } else {
        setReplyFeedback(receipt.errorMessage ?? copy("Check the platform to confirm your reply."));
      }
      await refresh();
    } catch (error) {
      setReplyFeedback(error instanceof Error ? error.message : copy("Could not send reply."));
    } finally {
      setReplying(false);
    }
  }

  async function likeItem() {
    if (isLiked) return;
    setLiking(true);
    setLikeFeedback(undefined);
    try {
      const receipt = transport
        ? await transport.like(item.id)
        : await inboxRequest<Receipt>(workspaceHref(`${actionUrl}/like`, workspaceId), { method: "PUT" });
      if (receipt.status === "sent") onLiked(item.id);
      else setLikeFeedback(receipt.errorMessage ?? copy("Check the platform to confirm your like."));
      void refresh();
    } catch (error) {
      setLikeFeedback(error instanceof Error ? error.message : copy("Could not like this item."));
    } finally {
      setLiking(false);
    }
  }

  return (
    <article className="border-t border-border/70 py-4 sm:py-5" id={`inbox-${item.id}`}>
      <div className="flex items-start gap-2.5 sm:gap-3">
        <PlatformIconBadge platform={item.platform} className="mt-0.5 size-7 border-0" iconClassName="text-xs" />
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span className="max-w-full truncate text-sm font-semibold text-foreground" title={item.author?.username}>
              <bdi>{author}</bdi>
            </span>
            {item.kind === "story_reply" || item.kind === "tag" || item.kind === "mention" ? (
              <Badge variant="secondary" className="max-w-full whitespace-normal wrap-anywhere">
                {kind}
              </Badge>
            ) : (
              <span>{kind}</span>
            )}
            {(showAccount || privateReply || onPost) && (
              <>
                <span aria-hidden>·</span>
                <bdi className="max-w-full truncate">{item.accountName}</bdi>
              </>
            )}
            <span aria-hidden>·</span>
            <time dateTime={item.createdAt} className="shrink-0">
              {new Intl.DateTimeFormat(locale, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              }).format(new Date(item.createdAt))}
            </time>
          </div>
          {(privateReply || onPost) && item.postId && (thumbnail || item.sourceBody) && (
            <button
              type="button"
              className="mt-2 flex w-full items-center gap-3 rounded-lg bg-muted/50 p-2 text-start text-xs text-muted-foreground hover:bg-muted"
              aria-label={copy("Preview original post")}
              onClick={() => setPreviewOpen(true)}>
              {thumbnail && (
                <img
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="size-12 shrink-0 rounded-md object-cover"
                  src={thumbnail}
                />
              )}
              <span className="min-w-0">
                <span className="block font-semibold text-foreground">
                  {privateReply ? copy("Story") : copy("Original post")}
                </span>
                <span className="line-clamp-2 wrap-anywhere">{item.sourceBody}</span>
              </span>
            </button>
          )}
          {privateReply && item.expiresAt && !item.reply && (
            <p className="mt-2 text-xs text-muted-foreground">
              {item.canReply
                ? copy("Reply by {{time}}", { time: new Date(item.expiresAt).toLocaleString(locale) })
                : copy("Reply window closed")}
            </p>
          )}
          <p dir="auto" className="mt-1.5 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
            {item.body || copy("This item has no text.")}
          </p>

          {((privateReply && canManage && !transport) ||
            item.canLike ||
            replyState === "sent" ||
            (item.canReply && !blocked)) && (
            <div className="mt-1.5 -ms-2 flex flex-wrap items-center gap-1 text-muted-foreground">
              {(isLiked || (canManage && item.canLike)) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={likeItem}
                  aria-pressed={isLiked}
                  disabled={isLiked}
                  className={cn("gap-1.5 px-2", isLiked && "text-rose-400 disabled:opacity-100")}>
                  <Heart className={cn("size-4", isLiked && "fill-current")} aria-hidden />
                  {isLiked ? copy("Liked") : copy("Like")}
                </Button>
              )}
              {canManage && item.canReply && !blocked && replyState !== "sent" && (
                <Button
                  type="button"
                  variant={open ? "secondary" : "ghost"}
                  size="sm"
                  onClick={() => setOpen(!open)}
                  aria-expanded={open}
                  data-inbox-reply
                  className="gap-1.5 px-2">
                  <MessageSquare className="size-4" aria-hidden />
                  {item.kind === "story_reply" ? copy("Reply privately") : copy("Reply")}
                </Button>
              )}
              {privateReply && canManage && !transport && !blocked && !replying && (
                <RemoveStory scope={scope} itemId={item.id} refresh={refresh} />
              )}
              {replyState === "sent" && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-expanded={showSentReply}
                  onClick={() => setShowSentReply(!showSentReply)}
                  disabled={!item.reply && !sent}>
                  {copy("Replied")}
                </Button>
              )}
            </div>
          )}

          {likeError && (
            <p role="status" className="mt-2 text-xs text-amber-300">
              {likeError}
            </p>
          )}
          {blocked && (
            <p role="status" className="mt-2 text-xs text-amber-300">
              {copy("Check the platform to confirm your reply.")}
            </p>
          )}
          {manageable && item.platform === "instagram" && (
            <CommentTools
              scope={scope}
              rulePostId={item.canAutomate ? item.postId : undefined}
              target={{ kind: "instagram", id: item.id, hidden: !!item.hidden }}
              refresh={refresh}
            />
          )}
          {showSentReply && (item.reply || sent) && replyState === "sent" && (
            <div className="mt-2 rounded-e-lg border-s-2 border-primary/60 bg-muted/40 p-3 text-sm">
              <div className="mb-1 flex flex-wrap gap-2 text-xs text-muted-foreground">
                <strong className="text-foreground">{item.accountName}</strong>
                {privateReply ? copy("Private reply") : copy("Replied")}
                {item.reply?.sentAt && (
                  <time dateTime={item.reply.sentAt}>{new Date(item.reply.sentAt).toLocaleString(locale)}</time>
                )}
              </div>
              <p dir="auto" className="wrap-anywhere whitespace-pre-wrap">
                {item.reply?.status === "sent" ? item.reply.body : sent}
              </p>
              {manageable && item.platform === "facebook" && item.reply?.pageReplyId && (
                <CommentTools
                  scope={scope}
                  target={{ kind: "reply", id: item.reply.pageReplyId, body: item.reply.body }}
                  refresh={async () => {
                    setSent(undefined);
                    await refresh();
                  }}
                />
              )}
              {item.reply?.nativeReplyUrl && (
                <a
                  className="mt-1 inline-block text-xs underline"
                  href={item.reply.nativeReplyUrl}
                  target="_blank"
                  rel="noreferrer">
                  {copy("Open on platform")}
                </a>
              )}
            </div>
          )}
          {open && !blocked && (
            <form onSubmit={replyToItem} className="mt-2 rounded-lg border border-border p-2">
              <div className="flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1 px-2 py-1 text-xs text-muted-foreground">
                <span>{copy("Replying as {{account}}", { account: item.accountName })}</span>
              </div>
              <textarea
                className="min-h-20 w-full resize-y rounded-md bg-transparent p-2 text-sm focus-visible:outline-2 focus-visible:outline-primary"
                aria-label={copy("Write a reply")}
                placeholder={copy("Write a reply…")}
                autoFocus
                maxLength={item.kind === "story_reply" ? 1000 : 5000}
                value={body}
                disabled={replying}
                onChange={(event) => {
                  setBody(event.target.value);
                  setReplyKey(undefined);
                }}
              />
              <div className="flex flex-wrap justify-end gap-2 border-t border-border/60 pt-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
                  {copy("Cancel")}
                </Button>
                <Button type="submit" value="stay" size="sm" variant="outline" disabled={replying || !body.trim()}>
                  {copy("Reply and stay")}
                </Button>
                <Button type="submit" value="next" size="sm" disabled={replying || !body.trim()}>
                  {replying ? copy("Sending…") : copy("Reply and next")}
                </Button>
              </div>
            </form>
          )}
          {(replyFeedback ?? (replyState === "failed" ? item.reply?.errorMessage : undefined)) && (
            <p role="status" className="mt-2 text-xs text-amber-300">
              {replyFeedback ?? item.reply?.errorMessage}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {item.postId && (
            <Button
              ref={previewTrigger}
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 text-muted-foreground"
              aria-label={copy("Preview original post")}
              title={copy("Preview original post")}
              onClick={() => setPreviewOpen(true)}>
              <Eye aria-hidden />
            </Button>
          )}
          {hasNativeItemLink && (
            <Button asChild variant="ghost" size="icon" className="size-9 text-muted-foreground">
              <a
                href={item.nativeUrl}
                target="_blank"
                rel="noreferrer"
                aria-label={copy("Open on platform")}
                title={copy("Open on platform")}>
                <ArrowUpRight aria-hidden />
              </a>
            </Button>
          )}
        </div>
        {previewOpen && (
          <Dialog open onOpenChange={setPreviewOpen}>
            <DialogContent
              className="max-h-[85dvh] overflow-y-auto sm:max-w-lg"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                previewTrigger.current?.focus();
              }}>
              <DialogHeader>
                <DialogTitle>{copy("Original post")}</DialogTitle>
                <DialogDescription>{item.accountName}</DialogDescription>
              </DialogHeader>
              {item.sourcePreview ? (
                <PlatformPostPreview
                  message={item.sourceBody}
                  media={item.sourcePreview.media}
                  selectedAccounts={[
                    {
                      id: item.accountId,
                      platform: item.platform,
                      username: item.accountUsername ?? null,
                      displayName: item.accountName,
                      email: null,
                      platformAccountId: item.accountId,
                      profilePicture: item.sourcePreview.profilePicture,
                    },
                  ]}
                  previewDate={item.sourcePreview.publishedAt ? new Date(item.sourcePreview.publishedAt) : null}
                />
              ) : (
                <p className="text-sm whitespace-pre-wrap">{item.sourceBody}</p>
              )}
            </DialogContent>
          </Dialog>
        )}
      </div>
    </article>
  );
}

export function SocialInbox({
  connection,
  workspaceId,
  workspaceName,
  canManage: canWrite = true,
  viewerId,
  embedded = false,
  platformSupport,
}: {
  /** Which platforms work today and which are coming soon. Without it the inbox shows no platform guidance. */
  platformSupport?: PlatformSupport;
  viewerId?: string;
  embedded?: boolean;
  connection?: string | null;
  workspaceId?: string;
  workspaceName?: string;
  canManage?: boolean;
}) {
  const { copy, locale } = useUiCopy();
  const transport = useContext(InboxTransport);
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>([]);
  const [activityKind, setActivityKind] = useState("");
  const [answered, setAnswered] = useState(false);
  const [needsReply, setNeedsReply] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string>();
  const [olderCheck, setOlderCheck] = useState<InboxRefreshResult>();
  const queryClient = useQueryClient();
  const queryKey = ["social-inbox", viewerId, workspaceId];
  const feed = useInfiniteQuery({
    queryKey: [...queryKey, selectedPlatforms, needsReply, activityKind, answered],
    initialPageParam: "",
    queryFn: ({ pageParam }): Promise<InboxPage & { canManage?: boolean }> => {
      if (transport)
        return transport.list({ platforms: selectedPlatforms, needsReply, cursor: pageParam || undefined });
      const query = new URLSearchParams();
      if (workspaceId) query.set("workspace", workspaceId);
      for (const platform of selectedPlatforms) query.append("platform", platform);
      if (activityKind) query.set("kind", activityKind);
      if (answered) query.set("answered", "true");
      if (needsReply) query.set("needsReply", "true");
      if (pageParam) query.set("cursor", pageParam);
      return inboxRequest<InboxPage>(`${base}/inbox?${query}`);
    },
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: !transport && activityKind === "story_reply" ? 5000 : canWrite ? false : 60_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const items = feed.isPlaceholderData ? [] : (feed.data?.pages.flatMap((page) => page.items) ?? []);
  const accounts = feed.data?.pages[0]?.accounts ?? [];
  const canManage = canWrite && feed.data?.pages[0]?.canManage !== false;
  const accountCounts = new Map<string, number>();
  for (const account of accounts) {
    accountCounts.set(account.platform, (accountCounts.get(account.platform) ?? 0) + 1);
  }
  const platforms = [
    ...new Set([...accountCounts.keys(), ...accounts.flatMap((account) => account.mentionStreams ?? [])]),
  ].sort((a, b) => platformLabel(a).localeCompare(platformLabel(b)));
  const lastSync = accounts
    .flatMap((account) => account.lastSyncedAt ?? [])
    .sort()
    .at(-1);
  const lastChecked = accounts
    .flatMap((account) => account.lastCheckedAt ?? [])
    .sort()
    .at(-1);
  // No connected account can feed the inbox yet: explain what is supported instead of an empty list.
  const unsupported = Boolean(platformSupport && feed.data && !feed.isPlaceholderData && accounts.length === 0);
  const canSync = canManage && accounts.some((account) => account.canSync);
  const filtered = answered || !!activityKind || needsReply || selectedPlatforms.length > 0;
  const showSyncMore =
    canManage &&
    accounts.some(
      (account) => account.hasMore && (selectedPlatforms.length === 0 || selectedPlatforms.includes(account.platform)),
    );
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey }),
      !transport && queryClient.invalidateQueries({ queryKey: ["ig-reply-rule", workspaceId] }),
    ]);
  };

  function confirmLike(itemId: string) {
    queryClient.setQueriesData<InfiniteData<InboxPage>>(
      { queryKey },
      (data) =>
        data && {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            items: page.items.map((item) =>
              item.id === itemId ? { ...item, liked: true, likeStatus: "sent", likeError: undefined } : item,
            ),
          })),
        },
    );
  }

  const autoSync = useQuery({
    queryKey: ["social-inbox-sync", viewerId, workspaceId],
    enabled: Boolean(viewerId) && canSync && !syncing,
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: false,
    queryFn: async () => {
      await (transport
        ? transport.refresh({ automatic: true })
        : inboxRequest(workspaceHref(`${base}/inbox/refresh`, workspaceId), jsonPost({ automatic: true })));
      if (
        !transport &&
        accounts.some((account) => account.mentionStreams?.some((stream) => stream !== "x" && stream !== "linkedin"))
      ) {
        await inboxRequest(
          workspaceHref(base + "/inbox/refresh", workspaceId),
          jsonPost({ automatic: true, mentions: true }),
        );
      }
      // A server-side sync may have updated the cache since our last read.
      await refresh();
      return true;
    },
  });

  async function sync(reset: boolean, mentions = false) {
    setSyncing(true);
    setSyncError(undefined);
    setOlderCheck(undefined);
    try {
      const input = {
        reset,
        ...(mentions && { mentions }),
        ...(selectedPlatforms.length > 0 ? { platforms: selectedPlatforms } : {}),
      };
      const result = await (transport
        ? transport.refresh(input)
        : inboxRequest<InboxRefreshResult>(workspaceHref(`${base}/inbox/refresh`, workspaceId), jsonPost(input)));
      if (mentions) {
        const failures = (result as { accounts?: { error?: string }[] })?.accounts?.flatMap((a) =>
          a.error ? [a.error] : [],
        );
        if (failures?.length) setSyncError([...new Set(failures)].join(" "));
      }
      await refresh();
      if (!reset) setOlderCheck(result);
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : copy("Could not refresh the inbox."));
    } finally {
      setSyncing(false);
    }
  }

  function focusNext(index: number) {
    const next = items
      .slice(index + 1)
      .find((item) => item.canReply && !["sent", "uncertain", "pending"].includes(item.reply?.status ?? ""));
    const button =
      next &&
      document
        .querySelector(`#${CSS.escape(`inbox-${next.id}`)}`)
        ?.querySelector<HTMLButtonElement>("[data-inbox-reply]");
    if (button?.getAttribute("aria-expanded") === "true") {
      button.closest("article")?.querySelector("textarea")?.focus();
    } else if (button) {
      button.click();
    } else {
      document.querySelector<HTMLElement>("#inbox-filters")?.focus();
    }
  }

  const Root = embedded ? "section" : "main";
  return (
    <Root className={cn("mx-auto max-w-6xl pb-16", !embedded && "px-[clamp(18px,4vw,48px)] pt-6")}>
      <header className="mb-5 flex flex-wrap items-center gap-2.5">
        <h1 className="me-auto text-2xl font-semibold tracking-tight wrap-anywhere">{copy("Inbox")}</h1>
        {!unsupported && (
          <>
            {!transport && canManage && accounts.some((a) => a.mentionStreams?.length) && (
              <Button
                className="order-last h-auto min-h-9 w-full whitespace-normal wrap-anywhere sm:order-none sm:w-auto"
                disabled={syncing}
                variant="outline"
                size="sm"
                onClick={() => sync(false, true)}>
                {copy("Refresh mentions")}
              </Button>
            )}
            <span className="min-w-0 text-xs text-muted-foreground wrap-anywhere empty:hidden" role="status">
              {syncing || autoSync.isFetching
                ? copy("Checking for new activity…")
                : lastChecked
                  ? copy("Last checked {{time}}", {
                      time: new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(
                        new Date(lastChecked),
                      ),
                    })
                  : null}
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="shrink-0"
              aria-label={copy("Refresh inbox")}
              title={copy("Refresh inbox")}
              onClick={() => sync(true)}
              disabled={syncing || !canSync}>
              <RefreshCw
                className={cn("size-4", (syncing || autoSync.isFetching) && "motion-safe:animate-spin")}
                aria-hidden
              />
            </Button>
          </>
        )}
      </header>
      {!transport && !embedded && (
        <InboxMonitors
          key={workspaceId ?? viewerId}
          workspaceId={workspaceId}
          viewerId={viewerId}
          canManage={canManage}
        />
      )}
      {!transport && !embedded && canManage && (
        <PageComments
          pages={accounts.filter((a) => a.platform === "facebook" && a.canPublishPageComment && !a.needsReconnect)}
          workspaceId={workspaceId}
          viewerId={viewerId}
        />
      )}
      {unsupported && platformSupport ? (
        <PlatformSupportPanel feature="inbox" support={platformSupport} workspaceId={workspaceId} />
      ) : (
        <>
          {(syncError || connection) && (
            <p role="status" className="mb-4 text-sm text-amber-600 dark:text-amber-300">
              {syncError ?? copy("The platform did not grant all inbox permissions.")}
            </p>
          )}
          <div className="mb-4 space-y-2">
            {accounts
              .filter(
                (account) =>
                  account.error ||
                  account.needsMentionPermission ||
                  account.permissionUrl ||
                  account.needsLikePermission ||
                  account.needsReconnect ||
                  account.noTrackedPosts,
              )
              .map((account) => (
                <div
                  key={account.id}
                  className="flex flex-wrap items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm">
                  <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" aria-hidden />
                  <PlatformIconBadge platform={account.platform} className="size-5" />
                  <span className="min-w-48 flex-1">
                    {(account.error ||
                      account.needsMentionPermission ||
                      account.permissionUrl ||
                      account.needsReconnect ||
                      account.needsLikePermission) && (
                      <>
                        <bdi>
                          {workspaceName || (workspaceId ? "" : copy("Personal Workspace"))} ·{" "}
                          {platformLabel(account.platform)} · {account.name}
                        </bdi>{" "}
                        · {copy("Social Inbox")} ·{" "}
                      </>
                    )}
                    {account.error ??
                      (account.needsReconnect || account.permissionUrl || account.needsMentionPermission
                        ? copy("Reconnect to enable inbox activity.")
                        : account.needsLikePermission
                          ? copy("Reconnect to sync likes from X.")
                          : account.platform === "x"
                            ? copy("Activity is available for tweets published through SimplePost.")
                            : copy("Activity is available for posts published through SimplePost."))}
                  </span>
                  {(account.permissionUrl ||
                    account.needsReconnect ||
                    account.needsMentionPermission ||
                    account.needsLikePermission) &&
                    canManage && (
                      <Button asChild variant="outline" size="sm">
                        <Link
                          href={
                            (transport && account.permissionUrl) ||
                            reconnectHref(account.id, workspaceHref("/inbox", workspaceId), workspaceId)
                          }>
                          {copy("Reconnect")}
                        </Link>
                      </Button>
                    )}
                </div>
              ))}
          </div>
          <section aria-label={copy("Inbox items")} className="rounded-xl border bg-card px-4 sm:px-5">
            <div id="inbox-filters" tabIndex={-1} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <PlatformFilter
                platforms={platforms}
                comingSoon={platformSupport?.comingSoon}
                selected={selectedPlatforms}
                onChange={(update) => setSelectedPlatforms((current) => update(current).sort())}
              />
              {!transport && accounts.length > 0 && (
                <select
                  className="h-9 max-w-full rounded-md border border-border bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={copy("Activity type")}
                  value={activityKind}
                  onChange={(event) => setActivityKind(event.target.value)}>
                  <option value="">{copy("Show all activity")}</option>
                  <option value="comment">{copy("Comment")}</option>
                  <option value="reply">{copy("Reply")}</option>
                  <option value="quote">{copy("Quote post")}</option>
                  {accounts.some((a) => a.platform === "instagram" && a.storyReplies) && (
                    <option value="story_reply">{copy("Story replies")}</option>
                  )}
                  {accounts.some((a) => a.mentionStreams?.length) && (
                    <>
                      <option value="mention">{copy("Account mentions")}</option>
                      <option value="tag">{copy("Account tags")}</option>
                    </>
                  )}
                </select>
              )}
              <Button
                size="sm"
                type="button"
                aria-pressed={needsReply}
                variant={needsReply ? "secondary" : "ghost"}
                onClick={() => {
                  setAnswered(false);
                  setNeedsReply(!needsReply);
                }}>
                {copy("Unanswered")}
              </Button>
              {!transport && (
                <Button
                  size="sm"
                  type="button"
                  aria-pressed={answered}
                  variant={answered ? "secondary" : "ghost"}
                  onClick={() => {
                    setAnswered(!answered);
                    setNeedsReply(false);
                  }}>
                  {copy("Replied")}
                </Button>
              )}
            </div>
            {platformSupport && <PlatformSupportCaption support={platformSupport} className="pb-3" />}
            {items.map((item, index) => (
              <InboxRow
                key={item.id}
                item={item}
                workspaceId={workspaceId}
                canManage={canManage}
                showAccount={(accountCounts.get(item.platform) ?? 0) > 1}
                refresh={refresh}
                onLiked={confirmLike}
                needsReply={needsReply}
                focusNext={() => focusNext(index)}
              />
            ))}
            {items.length === 0 && (
              <div className="border-t border-border px-5 py-12 text-center text-sm text-muted-foreground">
                {feed.isPending || feed.isPlaceholderData ? (
                  copy("Loading inbox…")
                ) : feed.isError ? (
                  feed.error.message
                ) : accounts.length === 0 ? (
                  <Link
                    className="text-primary underline underline-offset-4"
                    href={workspaceHref("/accounts", workspaceId)}>
                    {copy("Manage accounts")}
                  </Link>
                ) : !lastSync && autoSync.isFetching ? (
                  copy("Checking for new activity…")
                ) : !lastSync && autoSync.isError ? (
                  autoSync.error.message
                ) : filtered ? (
                  <div className="space-y-2">
                    <p>{copy("No activity matches these filters.")}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSelectedPlatforms([]);
                        setNeedsReply(false);
                        setAnswered(false);
                        setActivityKind("");
                      }}>
                      {copy("Clear filters")}
                    </Button>
                  </div>
                ) : accounts.some((account) => account.error) ? (
                  copy("Could not refresh the inbox.")
                ) : (
                  copy("No replies or mentions yet.")
                )}
              </div>
            )}
            {feed.hasNextPage && !feed.isPlaceholderData && (
              <div className="border-t border-border p-3 text-center">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => feed.fetchNextPage()}
                  disabled={feed.isFetchingNextPage}>
                  {copy("Load more")}
                </Button>
              </div>
            )}
          </section>

          {!showSyncMore && canSync && !feed.isPlaceholderData && lastChecked && (
            <p className="mt-3 text-end text-sm text-muted-foreground">
              {copy("No older posts are available for these accounts.")}
            </p>
          )}
          {(showSyncMore || olderCheck) && (
            <div className="mt-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
              <span className="text-sm text-muted-foreground" role="status">
                {olderCheck?.newItems === undefined
                  ? null
                  : olderCheck.newItems > 0
                    ? copy("New activity on older posts: {{count}}", { count: olderCheck.newItems })
                    : copy("No new activity in the posts just checked.")}
              </span>
              {showSyncMore && (
                <Button size="sm" variant="ghost" onClick={() => sync(false)} disabled={syncing}>
                  {copy("Check older posts")}
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </Root>
  );
}
