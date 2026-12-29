"use client";
import { useState } from "react";

import { useQuery, useMutation } from "@tanstack/react-query";

import { InstagramProfileSearch } from "@/components/meta-engagement";
import { PlatformIconBadge } from "@/components/platform-icons";
import { ThreadsProfileSearch } from "@/components/threads-profile-search";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { getPlatformName } from "@/components/visual/platforms";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useFeatures } from "@/hooks/use-features";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

interface Data {
  accounts: {
    id: string;
    platform: string;
    username: string | null;
    displayName: string | null;
    canLookupInstagramProfile?: boolean;
  }[];
  monitors: {
    id: string;
    accountId: string;
    query: string;
    name: string;
    paused: boolean;
    top: boolean;
    intervalMinutes: number;
    lastError: string | null;
  }[];
  items: {
    id: string;
    accountId: string;
    queries: string[];
    seen: boolean;
    url: string;
    publishedAt: string;
    body: string;
    author: string;
    replyStatus: string | null;
    replyBody: string | null;
  }[];
}
export function InboxMonitors({
  workspaceId,
  viewerId,
  canManage,
}: {
  workspaceId?: string;
  viewerId?: string;
  canManage: boolean;
}) {
  const { copy, locale } = useUiCopy();
  const confirm = useConfirm();
  const url = workspaceHref("/api/v1/social/monitors", workspaceId);
  const [selected, select] = useState("");
  const [term, setTerm] = useState("");
  const [active, filter] = useState("");
  const [edit, setEdit] = useState("");
  const [name, setName] = useState("");
  const [interval, setIntervalMinutes] = useState(60);
  const [top, setTop] = useState(false);
  const [paid, setPaid] = useState(false);
  const [reply, setReply] = useState("");
  const [body, setBody] = useState("");
  const [notice, setNotice] = useState("");
  const { hasFeature } = useFeatures();
  const feed = useQuery<Data>({
    enabled: hasFeature("ENGAGEMENT_ADVANCED"),
    retry: false,
    queryKey: ["social-monitors", viewerId, workspaceId],
    queryFn: async () => {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load monitors");
      return response.json();
    },
  });
  const account = feed.data?.accounts.find((a) => a.id === selected) ?? feed.data?.accounts[0];
  const platform = account?.platform ?? "";
  const isX = ["twitter", "x"].includes(platform);
  const tag = ["instagram", "forem"].includes(platform);
  const action = useMutation({
    mutationFn: async (input: Record<string, unknown>) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, accountId: account?.id }),
      });
      const data = await response.json();
      if (response.status === 409 && input.action === "reply") setReply("");
      if (!response.ok)
        throw new Error(typeof data.error === "string" ? data.error : "Check the connection and permissions.");
      return data;
    },
    onSuccess: (data, input) => {
      if (input.action === "save" || input.action === "search") {
        const query = String(input.query).trim();
        filter(tag ? query.replace(/^#/u, "").toLowerCase() : query);
        setEdit("");
        setPaid(false);
        setNotice(data.results ? copy("Search complete") : copy("Monitor saved"));
      }
      if (input.action === "delete") filter("");
      if (input.action === "reply") {
        setBody("");
        setReply("");
      }
      if (input.action === "delete" && input.id === edit) cancelEdit();
    },
    onSettled: async () => {
      await feed.refetch();
    },
  });
  function cancelEdit() {
    setEdit("");
    setName("");
    setTerm("");
    setTop(false);
    setIntervalMinutes(60);
  }
  if (!account || !feed.data) return null;
  const matches = feed.data.items.filter((i) => i.accountId === account.id && (!active || i.queries.includes(active)));
  const saved = feed.data.monitors.filter((m) => m.accountId === account.id);
  const busy = action.isPending;
  const duration = new Intl.NumberFormat(locale, { style: "unit", unit: "minute", unitDisplay: "short" });
  return (
    <details className="mb-5 min-w-0 rounded-2xl border border-border bg-card p-4 sm:p-5">
      <summary className="cursor-pointer rounded-md font-semibold focus-visible:ring-2 focus-visible:ring-ring">
        {copy("Monitors")}{" "}
        <Badge variant="secondary">
          {feed.data.items.filter((i) => !i.seen).length} {copy("unread")}
        </Badge>
      </summary>
      <div className="mt-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={copy("Account")}
            disabled={busy}
            className="h-9 max-w-full rounded-md border border-border bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring"
            value={account.id}
            onChange={(e) => {
              select(e.target.value);
              filter("");
              setTerm("");
              setName("");
              setEdit("");
              setPaid(false);
              setTop(false);
              setReply("");
              setBody("");
              setNotice("");
              action.reset();
            }}>
            {feed.data.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {getPlatformName(a.platform)} · {a.displayName || a.username || a.id}
              </option>
            ))}
          </select>
          {canManage &&
            hasFeature("POST_ANALYTICS") &&
            platform === "instagram" &&
            account.canLookupInstagramProfile && (
              <InstagramProfileSearch key={account.id} scope={{ accountId: account.id, workspaceId }} />
            )}
        </div>
        {platform === "threads" && (
          <ThreadsProfileSearch key={account.id} url={url} accountId={account.id} viewerId={viewerId} />
        )}
        {canManage && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || (isX && !paid)) return;
              setPaid(false);
              action.mutate({ action: "search", query: term, top, paid });
            }}>
            <div className="flex flex-wrap gap-2">
              <Input
                className="min-w-0 basis-full sm:flex-1"
                required
                maxLength={120}
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                placeholder={tag ? copy("One hashtag") : copy("Keyword or phrase")}
                aria-label={copy("Search term")}
              />
              {!isX && platform !== "forem" && (
                <select
                  aria-label={copy("Order")}
                  className="h-9 max-w-full rounded-md border border-border bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring"
                  value={String(top)}
                  onChange={(e) => setTop(e.target.value === "true")}>
                  <option value="false">{copy("Recent")}</option>
                  <option value="true">{copy("Top")}</option>
                </select>
              )}
              <Button disabled={busy || (isX && !paid)} type="submit">
                {copy("Search")}
              </Button>
            </div>
            {platform === "instagram" && (
              <p className="text-xs text-muted-foreground">
                {copy(
                  "Requires Facebook Login. Instagram allows 30 distinct hashtags per profile in seven days. Open a post on Instagram to comment.",
                )}
              </p>
            )}
            {isX ? (
              <label className="text-sm">
                <input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} />{" "}
                {copy("Allow one paid X search of up to 10 posts")}
              </label>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Input
                  maxLength={80}
                  className="min-w-0 basis-full sm:flex-1"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  aria-label={copy("Monitor name")}
                  placeholder={copy("Monitor name (optional)")}
                />
                <select
                  aria-label={copy("Refresh interval")}
                  className="h-9 max-w-full rounded-md border border-border bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring"
                  value={Math.max(platform === "youtube" ? 360 : 30, interval)}
                  onChange={(e) => setIntervalMinutes(Number(e.target.value))}>
                  {[30, 60, 360, 1440]
                    .filter((n) => platform !== "youtube" || n >= 360)
                    .map((n) => (
                      <option key={n} value={n}>
                        {duration.format(n)}
                      </option>
                    ))}
                </select>
                <Button
                  type="button"
                  disabled={busy || !term.trim()}
                  variant="outline"
                  onClick={() =>
                    action.mutate({
                      action: "save",
                      query: term,
                      name: name.trim() || undefined,
                      id: edit || undefined,
                      top,
                      intervalMinutes: interval,
                    })
                  }>
                  {edit ? copy("Update monitor") : copy("Save monitor")}
                </Button>
                {edit && (
                  <Button type="button" disabled={busy} variant="ghost" onClick={cancelEdit}>
                    {copy("Cancel")}
                  </Button>
                )}
              </div>
            )}
          </form>
        )}
        {action.error ? (
          <p role="alert" className="text-sm text-destructive">
            {action.error.message}
          </p>
        ) : (
          <p role="status" className="text-xs text-muted-foreground empty:hidden">
            {busy ? copy("Working…") : notice}
          </p>
        )}
        {saved.map((m) => (
          <div key={m.id} className="flex flex-wrap items-center gap-2 text-sm">
            <button
              className="rounded-sm text-start font-medium underline underline-offset-4 wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring"
              aria-pressed={active === m.query}
              onClick={() => filter(m.query)}>
              <bdi>{m.name}</bdi>
            </button>
            <span className="text-muted-foreground wrap-anywhere">
              <bdi>{m.query}</bdi> · {duration.format(m.intervalMinutes)}{" "}
              {m.paused && <Badge variant="outline">{copy("Paused")}</Badge>}
            </span>
            {canManage && (
              <div className="-ms-2 flex w-full flex-wrap gap-1 sm:ms-auto sm:w-auto">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setTerm(m.query);
                    setName(m.name);
                    setTop(m.top);
                    setIntervalMinutes(m.intervalMinutes);
                    setEdit(m.id);
                  }}>
                  {copy("Edit")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => action.mutate({ action: m.paused ? "resume" : "pause", id: m.id })}>
                  {m.paused ? copy("Resume") : copy("Pause")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    confirm(
                      copy("It stops looking for new posts. This can't be undone."),
                      () => action.mutate({ action: "delete", id: m.id }),
                      { title: copy("Delete this monitor?"), action: copy("Delete") },
                    );
                  }}>
                  {copy("Delete")}
                </Button>
              </div>
            )}
            {m.lastError && (
              <span className="w-full text-xs text-destructive wrap-anywhere" role="alert">
                {m.lastError}
              </span>
            )}
          </div>
        ))}
        {active && (
          <Button className="max-w-full" variant="outline" size="sm" onClick={() => filter("")}>
            <bdi className="truncate">{active}</bdi> · {copy("Clear filters")}
          </Button>
        )}
        {matches.length === 0 && <p className="text-sm text-muted-foreground">{copy("No matching posts yet.")}</p>}
        {matches.map((i) => (
          <article
            key={i.id}
            className="flex items-start gap-2.5 border-t border-border/70 pt-4 text-sm sm:gap-3 sm:pt-5">
            <PlatformIconBadge platform={platform} className="mt-0.5 size-7 border-0" iconClassName="text-xs" />
            <div className="min-w-0 flex-1 space-y-2 pt-0.5">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <bdi className="max-w-full truncate text-sm font-semibold text-foreground">
                  {i.author || getPlatformName(platform)}
                </bdi>
                {!i.seen && <Badge variant="secondary">{copy("unread")}</Badge>}
                <time dateTime={i.publishedAt}>
                  {new Intl.DateTimeFormat(locale, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  }).format(new Date(i.publishedAt))}
                </time>
                <bdi className="wrap-anywhere">{i.queries.join(", ")}</bdi>
              </div>
              <p dir="auto" className="whitespace-pre-wrap wrap-anywhere leading-relaxed">
                {i.body || copy("This item has no text.")}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  className="rounded-sm text-muted-foreground underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring"
                  href={i.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    if (!i.seen && canManage && !busy) action.mutate({ action: "seen", id: i.id });
                  }}>
                  {copy("Open original")}
                </a>
                {canManage && (
                  <>
                    {!i.replyStatus && ["threads", "bluesky", "youtube"].includes(platform) && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setReply(i.id);
                          setBody("");
                        }}>
                        {copy("Reply")}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => action.mutate({ action: "dismiss", id: i.id })}>
                      {copy("Dismiss")}
                    </Button>
                  </>
                )}
              </div>
              {i.replyStatus && (
                <div role="status" className="border-s-2 border-border ps-3 text-sm text-muted-foreground">
                  <p className={i.replyStatus === "sent" ? "text-xs" : "text-xs text-amber-700 dark:text-amber-300"}>
                    {i.replyStatus === "sent" ? copy("Replied") : copy("Check the platform to confirm your reply.")}
                  </p>
                  <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                    {i.replyBody}
                  </p>
                </div>
              )}
              {reply === i.id && !i.replyStatus && (
                <form
                  className="flex flex-col items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    action.mutate({ action: "reply", id: i.id, body });
                  }}>
                  <Textarea
                    autoResize
                    rows={2}
                    dir="auto"
                    maxLength={platform === "threads" ? 500 : platform === "bluesky" ? 300 : 5000}
                    required
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    aria-label={copy("Reply")}
                  />
                  <Button disabled={busy || !body.trim()} type="submit">
                    {copy("Send reply")}
                  </Button>
                </form>
              )}
            </div>
          </article>
        ))}
      </div>
    </details>
  );
}
