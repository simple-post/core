"use client";
import { useState } from "react";

import { useMutation, useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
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

export function CommentTools({
  scope,
  target,
  refresh,
}: {
  scope: Scope;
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
type Health = { active: boolean; last: string | null; checked: string; page: boolean };
export function MetaAccess({
  scope,
  platform,
  permissions,
  canCheck,
  viaPage,
}: {
  scope: Scope;
  platform: string;
  permissions: string | null;
  canCheck: boolean;
  viaPage?: boolean;
}) {
  const { copy, locale } = useUiCopy();
  const status = useMutation({ mutationFn: (action: string) => request<Health>(scope, { action }), retry: false });
  const granted = new Set(permissions?.split(/[ ,]+/u));
  const messages = granted.has(viaPage ? "instagram_manage_messages" : "instagram_business_manage_messages");
  const login =
    platform === "instagram"
      ? viaPage
        ? "Facebook Login"
        : "Instagram Login"
      : platform === "facebook"
        ? "Facebook"
        : "Threads";
  return (
    <>
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer font-medium">
          {copy("Permissions")} · {login}
        </summary>
        <div className="mt-2 flex flex-wrap gap-1">
          {[...granted].filter(Boolean).map((p) => (
            <code className="rounded bg-muted px-1.5 py-1 wrap-anywhere" key={p}>
              {p}
            </code>
          ))}
          {!permissions && copy("Reconnect")}
        </div>
        {canCheck && platform === "instagram" && messages && (
          <div className="mt-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{copy("Story replies")}</strong>
              <Button
                variant="outline"
                type="button"
                size="sm"
                disabled={status.isPending}
                onClick={() => status.mutate("check")}>
                {copy("Check subscription")}
              </Button>
              {(status.data?.active === false || status.error) && (
                <Button size="sm" type="button" disabled={status.isPending} onClick={() => status.mutate("retry")}>
                  {copy("Retry")}
                </Button>
              )}
            </div>
            {status.data && (
              <div role="status" className="space-y-1">
                <p>
                  {status.data.active ? copy("Subscribed") : copy("Not subscribed")} ·{" "}
                  {new Date(status.data.checked).toLocaleString(locale)}
                </p>
                <p>
                  {copy("Last Story reply")} ·{" "}
                  {status.data.last ? new Date(status.data.last).toLocaleString(locale) : "—"}
                </p>
              </div>
            )}
            {status.error && (
              <p role="alert" className="text-destructive">
                {status.error.message}
              </p>
            )}
          </div>
        )}
      </details>
      {platform === "instagram" && canCheck && viaPage && granted.has("instagram_manage_insights") && (
        <PublicProfile scope={scope} />
      )}
    </>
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
    <details className="mt-3 text-xs">
      <summary className="cursor-pointer font-medium">{copy("Public Instagram profile")}</summary>
      <form
        className="mt-2 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!profile.isPending && username) profile.mutate(username);
        }}>
        <Input
          className="min-w-32 flex-1"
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
        <div className="mt-3 space-y-2 wrap-anywhere" aria-live="polite">
          <strong>
            {result.name} @{result.username}
          </strong>
          <p>
            {copy("Followers")} {result.followers_count?.toLocaleString(locale) ?? "—"} · {copy("Posts")}{" "}
            {result.media_count?.toLocaleString(locale) ?? "—"}
          </p>
          {result.media?.data.map((post) => (
            <div className="space-y-1 border-t pt-2" key={post.permalink}>
              <p className="line-clamp-2">{post.caption}</p>
              <p>
                {copy("Likes")} {post.like_count?.toLocaleString(locale) ?? "—"} · {copy("Comments")}{" "}
                {post.comments_count?.toLocaleString(locale) ?? "—"}
              </p>
              <a href={post.permalink} className="underline" target="_blank" rel="noreferrer">
                {copy("Open on platform")}
              </a>
            </div>
          ))}
        </div>
      )}
    </details>
  );
}
