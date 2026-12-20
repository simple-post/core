"use client";
import { useState } from "react";

import { useQuery, useMutation } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

interface Data {
  accounts: { id: string; platform: string; username: string | null; displayName: string | null }[];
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
  const feed = useQuery<Data>({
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
      if (!response.ok)
        throw new Error(typeof data.error === "string" ? data.error : "Check the connection and permissions.");
      return data;
    },
    onSuccess: async (data, input) => {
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
      await feed.refetch();
    },
  });
  if (!account || !feed.data) return null;
  const matches = feed.data.items.filter((i) => i.accountId === account.id && (!active || i.queries.includes(active)));
  const saved = feed.data.monitors.filter((m) => m.accountId === account.id);
  const busy = action.isPending;
  return (
    <details className="mb-5 rounded-xl border p-4">
      <summary className="cursor-pointer font-medium">
        {copy("Monitors")} · {feed.data.items.filter((i) => !i.seen).length} {copy("unread")}
      </summary>
      <div className="mt-4 space-y-3">
        <select
          aria-label={copy("Account")}
          disabled={busy}
          className="max-w-full rounded-lg border bg-background p-2 text-sm"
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
              {a.platform} · {a.displayName || a.username || a.id}
            </option>
          ))}
        </select>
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
                className="min-w-40 flex-1"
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
                  className="rounded-md border bg-background p-2 text-sm"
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
                  className="min-w-36 flex-1"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  aria-label={copy("Monitor name")}
                  placeholder={copy("Monitor name (optional)")}
                />
                <select
                  aria-label={copy("Refresh interval")}
                  className="rounded-md border bg-background p-2 text-sm"
                  value={Math.max(platform === "youtube" ? 360 : 30, interval)}
                  onChange={(e) => setIntervalMinutes(Number(e.target.value))}>
                  {[30, 60, 360, 1440]
                    .filter((n) => platform !== "youtube" || n >= 360)
                    .map((n) => (
                      <option key={n} value={n}>
                        {n} min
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
              </div>
            )}
          </form>
        )}
        {action.error ? (
          <p role="alert" className="text-sm text-destructive">
            {action.error.message}
          </p>
        ) : (
          <p role="status" className="text-xs text-muted-foreground">
            {busy ? copy("Working…") : notice}
          </p>
        )}
        {saved.map((m) => (
          <div key={m.id} className="flex flex-wrap items-center gap-2 text-sm">
            <button className="font-medium underline" onClick={() => filter(m.query)}>
              {m.name}
            </button>
            <span className="text-muted-foreground">
              {m.query} · {m.intervalMinutes} min {m.paused && copy("Paused")}
            </span>
            {canManage && (
              <>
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
                    if (window.confirm(copy("Delete this monitor?"))) action.mutate({ action: "delete", id: m.id });
                  }}>
                  {copy("Delete")}
                </Button>
              </>
            )}
            {m.lastError && <span role="alert">{m.lastError}</span>}
          </div>
        ))}
        {active && (
          <Button variant="outline" size="sm" onClick={() => filter("")}>
            {active} ×
          </Button>
        )}
        {matches.length === 0 && <p className="text-sm text-muted-foreground">{copy("No matching posts yet.")}</p>}
        {matches.map((i) => (
          <article key={i.id} className="space-y-2 border-t pt-3 text-sm">
            <div className="text-xs text-muted-foreground">
              {!i.seen && "● "}
              {platform === "youtube" ? "YouTube" : platform} · {i.author} ·{" "}
              {new Date(i.publishedAt).toLocaleString(locale)} · {i.queries.join(", ")}
            </div>
            <p className="whitespace-pre-wrap break-words">{i.body}</p>
            <div className="flex flex-wrap items-center gap-2">
              <a
                className="underline"
                href={i.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  if (canManage && !busy) action.mutate({ action: "seen", id: i.id });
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
              <p>
                {i.replyStatus} · {i.replyBody}
              </p>
            )}
            {reply === i.id && (
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  action.mutate({ action: "reply", id: i.id, body });
                }}>
                <Input required value={body} onChange={(e) => setBody(e.target.value)} aria-label={copy("Reply")} />
                <Button disabled={busy || !body.trim()} type="submit">
                  {copy("Send reply")}
                </Button>
              </form>
            )}
          </article>
        ))}
      </div>
    </details>
  );
}
