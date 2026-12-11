"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import Link from "next/link";

import { PostPreview } from "@simple-post/preview-react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, CheckCircle2, ChevronDown, ChevronUp, Heart, MessageSquare, RefreshCw } from "lucide-react";
import { useTheme } from "next-themes";

import { PlatformIconBadge } from "@/components/platform-icons";
import { Button } from "@/components/ui/button";
import { getPlatformById } from "@/components/visual/platforms";
import { feedPreviewData } from "@/lib/feed/content";
import { FEED_UNREAD_QUERY_KEY } from "@/lib/feed/query-keys";
import type { SerializedFeedItem } from "@/lib/feed/store";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

interface FeedAccount {
  id: string;
  platform: string;
  username: string | null;
  displayName: string | null;
  canLike: boolean;
}

interface FeedPage {
  unreadCount: number;
  history: SerializedFeedItem[];
  unread: SerializedFeedItem[];
  hasMore: boolean;
  accounts?: FeedAccount[];
}

const SWIPE_DISTANCE = 60;
const WHEEL_DISTANCE = 140;
const NAVIGATION_COOLDOWN_MS = 450;
const PREFETCH_REMAINING = 5;

async function feedRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...init });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? "The Feed request failed.");
  return data as T;
}

function postJson(body: unknown): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function accountLabel(account: FeedAccount) {
  return account.username ? `@${account.username.replace(/^@/, "")}` : (account.displayName ?? account.id);
}

/**
 * One post at a time, oldest unread first. Moving past a post marks it seen, so
 * the Feed resumes at the same place on the next visit; earlier posts stay
 * reachable by moving back.
 */
export function FeedViewer({ readOnly = false }: { readOnly?: boolean }) {
  const { copy, locale } = useUiCopy();
  const { resolvedTheme } = useTheme();
  const queryClient = useQueryClient();
  const [items, setItems] = useState<SerializedFeedItem[]>([]);
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<"next" | "previous">("next");
  const [unreadCount, setUnreadCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [accounts, setAccounts] = useState<FeedAccount[]>([]);
  const [selectedAccounts, setSelectedAccounts] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [refreshing, setRefreshing] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState<"like" | "reply" | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const touch = useRef<{ y: number; atTop: boolean; atBottom: boolean } | null>(null);
  const wheel = useRef({ total: 0, lockedUntil: 0 });
  const loadingMore = useRef<number | null>(null);
  const pendingSeen = useRef(0);
  const resync = useRef(false);
  const generation = useRef(0);
  const [pageFailed, setPageFailed] = useState(false);

  const current = status === "ready" ? items[index] : undefined;
  const caughtUp = status === "ready" && !hasMore && index >= items.length;

  const publishUnread = useCallback(
    (count: number) => {
      setUnreadCount(count);
      queryClient.setQueryData(FEED_UNREAD_QUERY_KEY, { unreadCount: count });
    },
    [queryClient],
  );

  const load = useCallback(async () => {
    if (pendingSeen.current) {
      resync.current = true;
      return;
    }
    const request = ++generation.current;
    setRefreshing(true);
    setPageFailed(false);
    try {
      const page = await feedRequest<FeedPage>("/api/feed");
      if (request !== generation.current) return;
      setFeedback(null);
      setComposerOpen(false);
      setBody("");
      if (scroller.current) scroller.current.scrollTop = 0;
      setItems([...page.history, ...page.unread]);
      setIndex(page.history.length);
      setHasMore(page.hasMore);
      setAccounts(page.accounts ?? []);
      publishUnread(page.unreadCount);
      setStatus("ready");
    } catch {
      if (request === generation.current) setStatus("error");
    } finally {
      if (request === generation.current) setRefreshing(false);
    }
  }, [publishUnread]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!caughtUp) return;
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [caughtUp, load]);

  const loadMore = useCallback(async () => {
    const last = items.at(-1);
    if (status !== "ready" || !hasMore || !last || loadingMore.current === generation.current || refreshing) return;
    const request = generation.current;
    setPageFailed(false);
    loadingMore.current = request;
    try {
      const page = await feedRequest<FeedPage>(`/api/feed?after=${encodeURIComponent(last.id)}`);
      if (request !== generation.current) return;
      setItems((previous) => {
        const known = new Set(previous.map((item) => item.id));
        return [...previous, ...page.unread.filter((item) => !known.has(item.id))];
      });
      setHasMore(page.hasMore);
    } catch {
      if (request === generation.current) setPageFailed(true);
    } finally {
      if (loadingMore.current === request) loadingMore.current = null;
    }
  }, [hasMore, items, refreshing, status]);

  useEffect(() => {
    if (!pageFailed && items.length - index <= PREFETCH_REMAINING) void loadMore();
  }, [index, items.length, loadMore, pageFailed]);

  const replaceItem = (next: SerializedFeedItem) =>
    setItems((previous) => previous.map((item) => (item.id === next.id ? next : item)));

  const goTo = useCallback(
    (target: number) => {
      if (status !== "ready" || busy || refreshing || target < 0 || target > items.length || target === index) return;
      setDirection(target > index ? "next" : "previous");
      if (target > index && current && !current.seen) {
        const seen = current;
        setItems((previous) => previous.map((item) => (item.id === seen.id ? { ...item, seen: true } : item)));
        publishUnread(Math.max(0, unreadCount - 1));
        pendingSeen.current++;
        void feedRequest<{ unreadCount: number }>(`/api/feed/items/${encodeURIComponent(seen.id)}/seen`, {
          method: "POST",
        })
          .then(({ unreadCount: count }) => {
            if (pendingSeen.current === 1 && !resync.current) publishUnread(count);
          })
          .catch(() => {
            // Recover from the server's reading position, including a lost response after a successful write.
            resync.current = true;
          })
          .finally(() => {
            pendingSeen.current--;
            if (!pendingSeen.current && resync.current) {
              resync.current = false;
              void load();
            }
          });
      }
      setIndex(target);
      setComposerOpen(false);
      setBody("");
      setFeedback(null);
      if (scroller.current) scroller.current.scrollTop = 0;
    },
    [busy, current, index, items.length, load, publishUnread, refreshing, status, unreadCount],
  );

  const next = useCallback(() => goTo(index + 1), [goTo, index]);
  const previous = useCallback(() => goTo(index - 1), [goTo, index]);

  const platformAccounts = current ? accounts.filter((account) => account.platform === current.platform) : [];
  const actingAccountId = current ? (selectedAccounts[current.platform] ?? platformAccounts[0]?.id) : undefined;
  const actingAccount = platformAccounts.find((account) => account.id === actingAccountId);
  const canAct = !readOnly && Boolean(actingAccount);
  const replyState = current?.reply?.status;
  const canReply = canAct && current?.actions.reply && (!replyState || replyState === "failed");
  const canLike = !readOnly && actingAccount?.canLike && current?.actions.like && !current.like.liked;

  const like = useCallback(async () => {
    if (!current || !canLike || !actingAccountId || busy || refreshing) return;
    setBusy("like");
    setFeedback(null);
    try {
      const updated = await feedRequest<SerializedFeedItem>(
        `/api/feed/items/${encodeURIComponent(current.id)}/like`,
        postJson({ accountId: actingAccountId }),
      );
      replaceItem(updated);
      if (!updated.like.liked) setFeedback(updated.like.error ?? copy("Check the platform to confirm the like."));
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : copy("The like could not be sent."));
    } finally {
      setBusy(null);
    }
  }, [actingAccountId, busy, canLike, copy, current, refreshing]);

  async function reply(event: FormEvent) {
    event.preventDefault();
    if (!current || !canReply || !actingAccountId || !body.trim() || busy || refreshing) return;
    setBusy("reply");
    setFeedback(null);
    try {
      const updated = await feedRequest<SerializedFeedItem>(
        `/api/feed/items/${encodeURIComponent(current.id)}/reply`,
        postJson({ body, accountId: actingAccountId }),
      );
      replaceItem(updated);
      if (updated.reply?.status === "failed") {
        setFeedback(updated.reply?.error ?? copy("Check the platform to confirm your reply."));
      } else {
        setComposerOpen(false);
        setBody("");
      }
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : copy("The reply could not be sent."));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const typing =
        event.target instanceof Element &&
        event.target.closest("input, textarea, select, [contenteditable=true]") !== null;
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
      switch (event.key) {
        case "ArrowDown":
        case "j": {
          next();
          break;
        }
        case "ArrowUp":
        case "k": {
          previous();
          break;
        }
        case "l": {
          void like();
          break;
        }
        default: {
          if (event.key === "c" && canReply && !busy && !refreshing) setComposerOpen(true);
          else return;
        }
      }
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, canReply, like, next, previous, refreshing]);

  function edges() {
    const element = scroller.current;
    if (!element) return { atTop: true, atBottom: true };
    return {
      atTop: element.scrollTop <= 1,
      atBottom: element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
    };
  }

  function onWheel(event: React.WheelEvent) {
    const now = Date.now();
    if (now < wheel.current.lockedUntil || composerOpen) return;
    const { atTop, atBottom } = edges();
    if ((event.deltaY > 0 && !atBottom) || (event.deltaY < 0 && !atTop)) {
      wheel.current.total = 0;
      return;
    }
    wheel.current.total += event.deltaY;
    if (Math.abs(wheel.current.total) < WHEEL_DISTANCE) return;
    wheel.current = { total: 0, lockedUntil: now + NAVIGATION_COOLDOWN_MS };
    if (event.deltaY > 0) next();
    else previous();
  }

  const preview = useMemo(
    () =>
      current ? feedPreviewData(current, { locale, theme: resolvedTheme === "light" ? "light" : "dark" }) : undefined,
    [current, locale, resolvedTheme],
  );
  const platformName = current ? (getPlatformById(current.platform)?.name ?? current.platform) : "";
  const replyNotice =
    replyState === "uncertain"
      ? copy("Check the platform to confirm your reply.")
      : replyState === "pending"
        ? copy("Sending…")
        : replyState === "failed"
          ? current?.reply?.error
          : null;

  return (
    <main className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col px-3 pt-3 pb-4 sm:px-6">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">{copy("Feed")}</h1>
        <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
          {status === "ready" && copy("Unread: {{count}}", { count: unreadCount })}
        </p>
      </div>

      <div className="relative flex min-h-0 flex-1 gap-3">
        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-2xl border border-border bg-card"
          onWheel={onWheel}
          onTouchStart={(event) => {
            touch.current = { y: event.touches[0].clientY, ...edges() };
          }}
          onTouchEnd={(event) => {
            const start = touch.current;
            touch.current = null;
            if (!start || composerOpen) return;
            const distance = start.y - event.changedTouches[0].clientY;
            if (distance > SWIPE_DISTANCE && start.atBottom) next();
            else if (distance < -SWIPE_DISTANCE && start.atTop) previous();
          }}>
          {status === "loading" && <p className="p-6 text-sm text-muted-foreground">{copy("Loading feed…")}</p>}
          {status === "error" && (
            <div className="space-y-3 p-6 text-sm">
              <p>{copy("The Feed could not be loaded.")}</p>
              <Button size="sm" variant="outline" onClick={() => void load()}>
                {copy("Try again")}
              </Button>
            </div>
          )}
          {status === "ready" &&
            hasMore &&
            !current &&
            (pageFailed ? (
              <div className="space-y-3 p-6 text-sm">
                <p>{copy("The Feed could not be refreshed. Try again.")}</p>
                <Button onClick={() => void loadMore()}>{copy("Try again")}</Button>
              </div>
            ) : (
              <p className="p-6">{copy("Loading feed…")}</p>
            ))}
          {caughtUp && (
            <div className="flex h-full min-h-72 flex-col items-center justify-center gap-3 p-8 text-center">
              <CheckCircle2 className="size-10 text-primary" aria-hidden />
              <p className="font-medium">{copy("You're all caught up.")}</p>
              <p className="max-w-sm text-sm text-muted-foreground">
                {copy("New posts appear here when your automation adds them.")}
              </p>
              <Button size="sm" variant="outline" onClick={() => void load()} disabled={refreshing}>
                <RefreshCw className={cn("size-4", refreshing && "animate-spin")} aria-hidden />
                {copy("Check for new posts")}
              </Button>
            </div>
          )}
          {current && preview && (
            <article
              key={current.id}
              aria-label={copy("Post {{index}} of {{count}}", { index: index + 1, count: items.length })}
              className={cn(
                "animate-in fade-in-0 duration-300",
                direction === "next" ? "slide-in-from-bottom-8" : "slide-in-from-top-8",
              )}>
              <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2 text-xs text-muted-foreground">
                <span className="flex min-w-0 items-center gap-2">
                  <PlatformIconBadge platform={current.platform} className="size-5" />
                  <span className="truncate">{platformName}</span>
                  {current.seen && <span>· {copy("Seen")}</span>}
                </span>
                {current.nativeUrl && (
                  <a
                    className="inline-flex shrink-0 items-center gap-1 underline-offset-2 hover:underline"
                    href={current.nativeUrl}
                    target="_blank"
                    rel="noreferrer">
                    {copy("Open on platform")}
                    <ArrowUpRight className="size-3.5" aria-hidden />
                  </a>
                )}
              </div>
              <div className="flex justify-center p-2 sm:p-4">
                <PostPreview data={preview} style={{ width: "100%", maxWidth: 560 }} />
              </div>
            </article>
          )}
        </div>

        <div className="flex w-12 shrink-0 flex-col items-center justify-end gap-2 pb-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 rounded-full"
            onClick={previous}
            disabled={index === 0 || busy !== null || refreshing || status !== "ready"}
            aria-label={copy("Previous post")}
            title={copy("Previous post")}>
            <ChevronUp className="size-5" aria-hidden />
          </Button>
          {current?.actions.like && (
            <Button
              type="button"
              variant="secondary"
              size="icon"
              className={cn("size-11 rounded-full", current.like.liked && "text-rose-500")}
              onClick={() => void like()}
              disabled={!canLike || busy !== null || refreshing}
              aria-pressed={current.like.liked}
              aria-label={current.like.liked ? copy("Liked") : copy("Like")}
              title={current.like.liked ? copy("Liked") : copy("Like")}>
              <Heart className={cn("size-5", current.like.liked && "fill-current")} aria-hidden />
            </Button>
          )}
          {current?.actions.reply && (
            <Button
              type="button"
              variant={composerOpen ? "default" : "secondary"}
              size="icon"
              className="size-11 rounded-full"
              onClick={() => setComposerOpen(!composerOpen)}
              disabled={!canReply || busy !== null || refreshing}
              aria-expanded={composerOpen}
              aria-label={replyState === "sent" ? copy("Replied") : copy("Reply")}
              title={replyState === "sent" ? copy("Replied") : copy("Reply")}>
              <MessageSquare className={cn("size-5", replyState === "sent" && "fill-current")} aria-hidden />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 rounded-full"
            onClick={next}
            disabled={!current || busy !== null || refreshing || status !== "ready"}
            aria-label={copy("Next post")}
            title={copy("Next post")}>
            <ChevronDown className="size-5" aria-hidden />
          </Button>
        </div>
      </div>

      {!readOnly && current && (current.actions.like || current.actions.reply) && !canAct && (
        <p className="mt-2 text-xs text-muted-foreground">
          {copy("Connect a {{platform}} account to like or reply.", { platform: platformName })}{" "}
          <Link className="underline" href="/accounts">
            {copy("Accounts")}
          </Link>
        </p>
      )}
      {!readOnly && current && platformAccounts.length > 1 && (
        <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          {copy("Act as")}
          <select
            className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
            disabled={busy !== null}
            value={actingAccountId}
            onChange={(event) =>
              setSelectedAccounts((previous) => ({ ...previous, [current.platform]: event.target.value }))
            }>
            {platformAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {accountLabel(account)}
              </option>
            ))}
          </select>
        </label>
      )}
      {current?.reply?.status === "sent" && (
        <div className="mt-2 border-s-2 border-border ps-3 text-sm text-muted-foreground">
          <p className="wrap-anywhere whitespace-pre-wrap">{current.reply.body}</p>
          {current.reply.nativeUrl && (
            <a
              className="mt-1 inline-block text-xs underline"
              href={current.reply.nativeUrl}
              target="_blank"
              rel="noreferrer">
              {copy("Open on platform")}
            </a>
          )}
        </div>
      )}
      {composerOpen && canReply && current && actingAccount && (
        <form onSubmit={reply} className="mt-2 rounded-lg border border-border p-2">
          <p className="px-2 py-1 text-xs text-muted-foreground">
            {copy("Replying as {{account}}", { account: accountLabel(actingAccount) })}
          </p>
          <textarea
            className="min-h-20 w-full resize-y rounded-md bg-transparent p-2 text-sm focus-visible:outline-2 focus-visible:outline-primary"
            aria-label={copy("Write a reply")}
            placeholder={copy("Write a reply…")}
            autoFocus
            maxLength={5000}
            value={body}
            disabled={busy === "reply"}
            onChange={(event) => setBody(event.target.value)}
          />
          <div className="flex justify-end gap-2 border-t border-border/60 pt-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setComposerOpen(false)}>
              {copy("Cancel")}
            </Button>
            <Button size="sm" disabled={busy === "reply" || !body.trim()}>
              {busy === "reply" ? copy("Sending…") : copy("Reply")}
            </Button>
          </div>
        </form>
      )}
      {(feedback ?? replyNotice) && (
        <p role="status" className="mt-2 text-xs text-amber-500">
          {feedback ?? replyNotice}
        </p>
      )}
    </main>
  );
}
