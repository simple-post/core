"use client";
import { useState } from "react";

import { useMutation, useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogDescription, DialogTrigger, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { PublicInstagram } from "@/lib/social/meta-graph";

type Scope = { accountId: string; workspaceId?: string };
async function request<T>({ accountId, workspaceId }: Scope, data: Record<string, unknown>): Promise<T> {
  const response = await fetch(workspaceHref("/api/social/meta", workspaceId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accountId, ...data }),
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(typeof result.error === "string" ? result.error : "Check the connection and permissions.");
  return result;
}

export function ReplyRule({ scope, itemId, postId }: { scope: Scope; itemId: string; postId: string }) {
  const { copy } = useUiCopy();
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [body, setBody] = useState("");
  const rule = useQuery({
    queryKey: ["ig-reply-rule", scope.workspaceId, scope.accountId, postId],
    // Keep an armed rule refreshable after its dialog closes. Inactive posts
    // must not issue a request per comment when the Inbox refreshes.
    enabled: (query) => open || Boolean(query.state.data?.rule),
    refetchInterval: open ? 5000 : false,
    retry: false,
    queryFn: () => request<{ rule: { keyword: string; body: string } | null }>(scope, { action: "getRule", itemId }),
  });
  const change = useMutation({
    mutationFn: (action: "setRule" | "clearRule") => request(scope, { action, itemId, keyword, body }),
    retry: false,
    onSuccess: async () => {
      setKeyword("");
      setBody("");
      await rule.refetch();
    },
  });
  const active = !rule.isError && rule.data?.rule;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" type="button">
          {copy("Auto-reply")}
          {active && <span className="text-primary">{copy("Active")}</span>}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{copy("Auto-reply")}</DialogTitle>
        <DialogDescription>
          {copy("Reply publicly once to the next exact match on this post. Expires in 24 hours.")}
        </DialogDescription>
        {rule.error ? (
          <p role="alert">{rule.error.message}</p>
        ) : active ? (
          <>
            <strong className="break-all">{active.keyword}</strong>
            <p dir="auto" className="break-words">
              {active.body}
            </p>
            <Button disabled={change.isPending} onClick={() => change.mutate("clearRule")}>
              {copy("Remove")}
            </Button>
          </>
        ) : (
          rule.data && (
            <>
              <label className="space-y-1 text-sm">
                {copy("Keyword or phrase")}
                <Input
                  aria-label={copy("Keyword or phrase")}
                  placeholder={copy("Keyword or phrase")}
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  maxLength={80}
                />
              </label>
              <label className="space-y-1 text-sm">
                {copy("Reply")}
                <Textarea
                  aria-label={copy("Reply")}
                  placeholder={copy("Reply")}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  maxLength={500}
                />
              </label>
              <Button
                disabled={keyword.trim().length < 2 || !body.trim() || change.isPending}
                onClick={() => change.mutate("setRule")}>
                {copy("Enable auto-reply")}
              </Button>
            </>
          )
        )}
        {change.error && <p role="alert">{change.error.message}</p>}
      </DialogContent>
    </Dialog>
  );
}

export function RemoveStory({
  scope,
  itemId,
  refresh,
}: {
  scope: Scope;
  itemId: string;
  refresh: () => Promise<unknown>;
}) {
  const { copy } = useUiCopy();
  const confirm = useConfirm();
  const erase = useMutation({
    mutationFn: () => request(scope, { action: "eraseStory", itemId }),
    retry: false,
    onSuccess: async () => {
      await refresh();
    },
  });
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={erase.isPending}
        onClick={() =>
          confirm(copy("Delete this conversation from SimplePost? It will stay on Instagram."), () => erase.mutate(), {
            action: copy("Delete"),
          })
        }>
        {copy("Delete")}
      </Button>
      {erase.error && <span role="alert">{erase.error.message}</span>}
    </>
  );
}

export function CommentTools({
  rulePostId,
  scope,
  target,
  refresh,
}: {
  scope: Scope;
  rulePostId?: string;
  target: { kind: "instagram"; id: string; hidden: boolean } | { kind: "comment" | "reply"; id: string; body: string };
  refresh: () => Promise<unknown>;
}) {
  const { copy } = useUiCopy();
  const confirm = useConfirm();
  const [draft, setDraft] = useState<string>();
  const change = useMutation({
    mutationFn: (action: string) =>
      request(
        scope,
        target.kind === "instagram"
          ? { action, itemId: target.id }
          : { action, kind: target.kind, id: target.id, body: action === "edit" ? draft : undefined },
      ),
    onSuccess: async () => {
      setDraft(undefined);
      await refresh();
    },
    retry: false,
  });
  const busy = change.isPending;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
      {target.kind === "instagram" ? (
        <>
          {target.hidden && <span className="rounded bg-muted px-2 py-1">{copy("Hidden")}</span>}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => change.mutate(target.hidden ? "restore" : "hide")}>
            {target.hidden ? copy("Unhide") : copy("Hide")}
          </Button>
        </>
      ) : draft === undefined ? (
        <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={() => setDraft(target.body)}>
          {copy("Edit")}
        </Button>
      ) : (
        <div className="w-full space-y-2">
          <Textarea
            aria-label={copy("Edit")}
            maxLength={5000}
            disabled={busy}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button
            size="sm"
            type="button"
            disabled={busy || !draft.trim() || draft.trim() === target.body}
            onClick={() => change.mutate("edit")}>
            {copy("Save")}
          </Button>
          <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>
            {copy("Cancel")}
          </Button>
        </div>
      )}
      {target.kind === "instagram" && rulePostId && <ReplyRule scope={scope} itemId={target.id} postId={rulePostId} />}
      {draft === undefined && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-destructive"
          disabled={busy}
          onClick={() =>
            confirm(
              copy("Permanently delete this comment on {{platform}}?", {
                platform: target.kind === "instagram" ? "Instagram" : "Facebook",
              }),
              () => change.mutate(target.kind === "instagram" ? "remove" : "delete"),
              { action: copy("Delete") },
            )
          }>
          {copy("Delete")}
        </Button>
      )}
      {change.error && (
        <span role="alert" className="text-destructive">
          {change.error.message}
        </span>
      )}
    </div>
  );
}

type PagePost = {
  id: string;
  message: string;
  url?: string;
  publishedAt: string | null;
  comments: { id: string; body: string; status: string; createdAt: string }[];
};
export function PageComments({
  pages,
  workspaceId,
  viewerId,
}: {
  pages: { id: string; name: string }[];
  workspaceId?: string;
  viewerId?: string;
}) {
  const { copy } = useUiCopy();
  const [open, setOpen] = useState(false);
  const [selected, select] = useState("");
  const page = pages.find((p) => p.id === selected) ?? pages[0];
  if (!page) return null;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)} className="mb-5 rounded-2xl border bg-card p-4 sm:p-5">
      <summary className="cursor-pointer font-semibold">{copy("Facebook Page comments")}</summary>
      <div className="mt-4 space-y-3">
        <select
          aria-label={copy("Account")}
          className="max-w-full rounded-md border bg-background p-2 text-sm"
          value={page.id}
          onChange={(e) => select(e.target.value)}>
          {pages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {open && (
          <PostPicker key={page.id} scope={{ accountId: page.id, workspaceId }} viewerId={viewerId} name={page.name} />
        )}
      </div>
    </details>
  );
}
function PostPicker({ scope, viewerId, name }: { scope: Scope; viewerId?: string; name: string }) {
  const { copy, locale } = useUiCopy();
  const [id, select] = useState("");
  const posts = useQuery({
    queryKey: ["page-comments", viewerId, scope.workspaceId, scope.accountId],
    queryFn: () => request<PagePost[]>(scope, { action: "posts" }),
    retry: false,
  });
  const selected = posts.data?.find((p) => p.id === id) ?? (id ? undefined : posts.data?.[0]);
  if (!posts.data) return <p role="status">{posts.error?.message ?? copy("Loading…")}</p>;
  if (posts.data.length === 0) return <p>{copy("No posts yet.")}</p>;
  return (
    <>
      <select
        className="block w-full truncate rounded-md border bg-background p-2 text-sm"
        aria-label={copy("Post")}
        value={selected?.id ?? ""}
        onChange={(e) => select(e.target.value)}>
        {!selected && <option value="">{copy("Select a post")}</option>}
        {posts.data.map((p) => (
          <option key={p.id} value={p.id}>
            {p.publishedAt ? new Date(p.publishedAt).toLocaleDateString(locale) : ""} ·{" "}
            {p.message?.slice(0, 100) || p.id}
          </option>
        ))}
      </select>
      {selected && <PageComposer key={selected.id} scope={scope} post={selected} name={name} refresh={posts.refetch} />}
    </>
  );
}
function PageComposer({
  scope,
  post,
  name,
  refresh,
}: {
  scope: Scope;
  post: PagePost;
  name: string;
  refresh: () => Promise<unknown>;
}) {
  const { copy, locale } = useUiCopy();
  const [body, setBody] = useState("");
  const [key, setKey] = useState("");
  const publish = useMutation({
    mutationFn: (key: string) => request(scope, { action: "create", key, body, postId: post.id }),
    retry: false,
    onSuccess: () => {
      setBody("");
      setKey("");
    },
    onSettled: async () => {
      await refresh();
    },
  });
  return (
    <div className="space-y-3 text-sm">
      <div className="rounded-lg bg-muted/50 p-3">
        <p className="wrap-anywhere whitespace-pre-wrap">{post.message}</p>
        {post.url && (
          <a href={post.url} className="text-xs underline" target="_blank" rel="noreferrer">
            {copy("Open on platform")}
          </a>
        )}
      </div>
      {post.comments.map((comment) => (
        <div key={comment.id} className="border-s-2 border-primary/50 ps-3">
          <strong>{name}</strong> ·{" "}
          <time className="text-xs text-muted-foreground">{new Date(comment.createdAt).toLocaleString(locale)}</time>
          <p className="wrap-anywhere whitespace-pre-wrap">{comment.body}</p>
          {comment.status === "sent" ? (
            <CommentTools
              scope={scope}
              target={{ kind: "comment", id: comment.id, body: comment.body }}
              refresh={refresh}
            />
          ) : (
            <p role="status">
              {comment.status === "failed" ? copy("Failed") : copy("Check the platform to confirm your reply.")}
            </p>
          )}
        </div>
      ))}
      <Textarea
        value={body}
        placeholder={copy("Comment")}
        aria-label={copy("Comment")}
        maxLength={5000}
        disabled={publish.isPending}
        onChange={(e) => {
          setBody(e.target.value);
          setKey("");
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{copy("Post as {{account}}", { account: name })}</span>
        <Button
          size="sm"
          type="button"
          disabled={publish.isPending || !body.trim()}
          onClick={() => {
            const next = key || crypto.randomUUID();
            setKey(next);
            publish.mutate(next);
          }}>
          {copy("Publish comment")}
        </Button>
      </div>
      {publish.error && (
        <p role="alert" className="text-destructive">
          {publish.error.message}
        </p>
      )}
    </div>
  );
}
export function InstagramProfileSearch({ scope }: { scope: Scope }) {
  const { copy } = useUiCopy();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="ghost">
          {copy("Public Instagram profile")}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="max-h-[85dvh] overflow-y-auto">
        <DialogTitle className="pe-5">{copy("Public Instagram profile")}</DialogTitle>
        <PublicProfile scope={scope} />
      </DialogContent>
    </Dialog>
  );
}
function PublicProfile({ scope }: { scope: Scope }) {
  const { copy, locale } = useUiCopy();
  const [input, setInput] = useState("");
  const username = input.trim().replace(/^@/u, "").toLowerCase();
  const profile = useMutation({
    mutationFn: (username: string) => request<PublicInstagram>(scope, { action: "profile", username }),
    retry: false,
  });
  const result = profile.data;
  return (
    <>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!profile.isPending && username) profile.mutate(username);
        }}>
        <Input
          className="min-w-0 flex-1"
          aria-label={copy("Instagram username")}
          placeholder="@instagram"
          maxLength={31}
          value={input}
          disabled={profile.isPending}
          onChange={(e) => {
            setInput(e.target.value);
            profile.reset();
          }}
        />
        <Button size="sm" type="submit" disabled={!username || profile.isPending}>
          {profile.isPending ? copy("Loading…") : copy("Search")}
        </Button>
      </form>
      {profile.error && (
        <p role="alert" className="mt-2 text-destructive">
          {profile.error.message}
        </p>
      )}
      {result && (
        <div className="space-y-3 text-sm wrap-anywhere" aria-live="polite">
          <div>
            <div className="font-medium">
              {result.name} <bdi className="text-muted-foreground">@{result.username}</bdi>
            </div>
            <p className="mt-1 text-muted-foreground">
              {copy("Followers")} {result.followers_count?.toLocaleString(locale) ?? "—"} · {copy("Posts")}{" "}
              {result.media_count?.toLocaleString(locale) ?? "—"}
            </p>
          </div>
          {result.media?.data.map((post) => (
            <div className="space-y-1 border-t pt-3" key={post.permalink}>
              <p className="line-clamp-2">{post.caption}</p>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <p className="text-muted-foreground">
                  {copy("Likes")} {post.like_count?.toLocaleString(locale) ?? "—"} · {copy("Comments")}{" "}
                  {post.comments_count?.toLocaleString(locale) ?? "—"}
                </p>
                <a href={post.permalink} className="underline" target="_blank" rel="noreferrer">
                  {copy("Open on platform")}
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
