import { useCallback, useContext, useEffect, useMemo, useState, type ComponentProps } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import { AccountCustomizeView } from "@/components/account-customize-view";
import { DEFAULT_DRAFT, PostDraftProvider, usePostDraft } from "@/components/post-draft-context";
import { Button } from "@/components/ui/button";
import { PostsDashboardBody } from "@/components/visual/posts-dashboard";
import { SectionNavigation } from "@/components/visual/section-link";
import { workspaceDraftFromPost } from "@/components/workspaces/composer-draft";
import { workspaceFilesPath } from "@/components/workspaces/media";
import { TeamDashboardView, TeamPostView } from "@/components/workspaces/team-views";
import type { FileInfo, Item, Run, Workspace } from "@/components/workspaces/types";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { WorkspacePostForm } from "@/components/workspaces/workspace-post-form";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { SlotPrefill } from "@/lib/scheduling/slot-link";
import type { Variant } from "@/lib/workspaces/contracts";

import { onWorkspaceUpload, rememberTeamAccounts } from "../api-bridge";

import { callTool } from "./host";
import { useTeamFilePreviews } from "./team-file-previews";

import type { App } from "@modelcontextprotocol/ext-apps";

export type TeamView =
  | { kind: "compose"; day?: Date; slot?: SlotPrefill }
  | { kind: "post"; id: string; review?: boolean; editing?: boolean };

export function useTeamWorkspace(app: App, workspaceId?: string) {
  return useQuery({
    queryKey: ["mcp-team-workspace", workspaceId],
    enabled: Boolean(workspaceId),
    staleTime: 0,
    queryFn: async () => {
      const workspace = await callTool<Workspace>(app, "get_simplepost_team_workspace", { workspaceId }, "_meta");
      rememberTeamAccounts(workspace);
      return workspace;
    },
  });
}

function variantFileIds(variants: Variant[]) {
  return variants.flatMap((variant) => [
    ...(variant.thumbnailFileId ? [variant.thumbnailFileId] : []),
    ...variant.fileIds,
    ...(variant.thread ?? []).flatMap((segment) => segment.fileIds ?? []),
  ]);
}

/** Workspace files need a web session, so one attached here is loaded through MCP and then shown from that copy. */
function AttachedFilePreviews({
  workspace,
  preview,
}: {
  workspace: Workspace;
  preview: (id: string) => Promise<void>;
}) {
  const { media, setMedia } = usePostDraft();
  useEffect(() => {
    const path = `${workspaceFilesPath(workspace.id)}/`;
    const loaded = new Map(workspace.files.map((file) => [file.id, file.url]));
    let changed = false;
    const next = media.map((item) => {
      if (!item.url.startsWith(path)) return item;
      const url = item.id && loaded.get(item.id);
      if (!url || url === item.url) {
        if (item.id) void preview(item.id);
        return item;
      }
      changed = true;
      return { ...item, url };
    });
    if (changed) setMedia(next);
  }, [media, preview, setMedia, workspace]);
  return null;
}

/** The web composer. Its routes are /schedule or /posts/ID/edit, plus /advanced/ACCOUNT for one account's settings. */
function TeamComposer({
  plannedDay,
  slot,
  preview,
  ...props
}: { preview: (id: string) => Promise<void> } & Pick<
  ComponentProps<typeof WorkspacePostForm>,
  "workspace" | "post" | "plannedDay" | "slot" | "busy" | "run" | "close"
>) {
  const { copy } = useUiCopy();
  const { workspace, post } = props;
  const navigate = useContext(SectionNavigation);
  const [draft] = useState(() => (post ? workspaceDraftFromPost(workspace.id, workspace.files, post) : DEFAULT_DRAFT));
  const [accountId, setAccountId] = useState<string | null>(null);
  // The chosen day applies once, not again after visiting an account's settings.
  const [planned, setPlanned] = useState(true);
  const composerPath = post ? `/posts/${post.id}/edit` : "/schedule";
  const follow = (href: string) => {
    const { pathname } = new URL(href, "https://widget.invalid");
    if (pathname === composerPath) setAccountId(null);
    else if (pathname.startsWith(`${composerPath}/advanced/`)) {
      setPlanned(false);
      setAccountId(decodeURIComponent(pathname.slice(`${composerPath}/advanced/`.length)));
    } else navigate?.(href);
  };
  return (
    <SectionNavigation.Provider value={follow}>
      <PostDraftProvider initialDraft={draft} workspaceId={workspace.id}>
        <AttachedFilePreviews workspace={workspace} preview={preview} />
        {accountId ? (
          <AccountCustomizeView
            accountId={accountId}
            backHref={workspaceHref(composerPath, workspace.id)}
            backLabel={copy("Back to post")}
          />
        ) : (
          <WorkspacePostForm {...props} {...(planned && { plannedDay, slot })} />
        )}
      </PostDraftProvider>
    </SectionNavigation.Provider>
  );
}

const PREVIEW_WAIT_MS = 8000;

export function WidgetTeamWorkspace({
  app,
  workspaceId,
  appOrigin,
  canCollaborate,
  view,
  onChange,
}: {
  app: App;
  workspaceId: string;
  appOrigin: string;
  canCollaborate: boolean;
  view: TeamView | null;
  onChange: (view: TeamView | null) => void;
}) {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState("drafts");
  const [category, setCategory] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const query = useTeamWorkspace(app, workspaceId);
  const { urls, preview, remember } = useTeamFilePreviews(app, workspaceId);
  const [uploaded, setUploaded] = useState<FileInfo[]>([]);
  useEffect(
    () =>
      onWorkspaceUpload((id, file, url) => {
        if (id !== workspaceId) return;
        remember(file.id, url);
        setUploaded((files) => [...files, file]);
      }),
    [remember, workspaceId],
  );

  const viewedPost = view?.kind === "post" ? query.data?.posts.find((item) => item.id === view.id) : undefined;
  // The composer reads file URLs once, when it opens, so an edit waits for its previews.
  const [previewsReady, setPreviewsReady] = useState<string>();
  useEffect(() => {
    if (!viewedPost) return;
    const ready = () => setPreviewsReady(viewedPost.id);
    const timeout = window.setTimeout(ready, PREVIEW_WAIT_MS);
    void Promise.all(variantFileIds(viewedPost.variants).map((id) => preview(id))).then(ready);
    for (const id of variantFileIds(viewedPost.reviews.flatMap((review) => review.snapshot.variants))) void preview(id);
    return () => window.clearTimeout(timeout);
  }, [preview, viewedPost]);

  const workspace = useMemo(() => {
    if (!query.data) return;
    const saved = new Set(query.data.files.map((file) => file.id));
    return {
      ...query.data,
      files: [...query.data.files, ...uploaded.filter((file) => !saved.has(file.id))].map((file) => ({
        ...file,
        url: urls[file.id] ?? file.url,
      })),
    };
  }, [query.data, uploaded, urls]);
  const close = useCallback((post?: Item) => onChange(post ? { kind: "post", id: post.id } : null), [onChange]);
  if (!workspace) {
    return query.isError ? (
      <div role="alert" className="space-y-2">
        <p>{query.error.message}</p>
        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
          {copy("Reload workspace")}
        </Button>
      </div>
    ) : (
      <p role="status">{copy("Loading workspace…")}</p>
    );
  }
  const post = view?.kind === "post" ? workspace.posts.find((item) => item.id === view.id) : undefined;
  const canEdit = canCollaborate && workspace.member.role !== "Viewer";
  // Only the web app may change a post with YouTube.
  const webOnly = [post, ...(post?.reviews.map((review) => review.snapshot) ?? [])].some((version) =>
    version?.variants.some((variant) => variant.platform === "youtube"),
  );
  const run: Run = async (command) => {
    if (!canCollaborate) return false;
    setError("");
    setBusy(true);
    try {
      const result = await callTool<{ postId?: string; deliveryError?: string }>(app, "update_workspace_post", {
        workspaceId,
        command,
      });
      if (result.deliveryError) setError(result.deliveryError);
      if (command.action === "deletePost") onChange(null);
      void queryClient.invalidateQueries({ queryKey: ["posting-slots", "next"] });
      await query.refetch();
      if ((command.action === "createPost" || command.action === "edit") && result.postId)
        onChange({ kind: "post", id: result.postId });
      return true;
    } catch (error_) {
      void query.refetch();
      setError(error_ instanceof Error ? error_.message : copy("Could not save changes"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!view)
    return (
      <TeamDashboardView
        workspace={workspace}
        Layout={PostsDashboardBody}
        category={category}
        setCategory={setCategory}
        tab={tab}
        setTab={setTab}
        open={(id) => onChange({ kind: "post", id })}
        create={canEdit ? (day, slot) => onChange({ kind: "compose", day, slot }) : undefined}
      />
    );

  const editing = view.kind === "compose" || (view.editing && !webOnly);
  const webPath =
    view.kind === "compose" ? "/schedule" : `/posts/${encodeURIComponent(view.id)}${editing ? "/edit" : ""}`;
  const webUrl = new URL(workspaceHref(webPath, workspaceId), appOrigin);
  if (view.kind === "post" && view.review) webUrl.searchParams.set("review", "1");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => onChange(null)}>
          {copy("Back to posts")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void app.openLink({ url: webUrl.href })}>
          {copy("Open in web app")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {view.kind === "post" && !post ? (
        <p>{copy("Post unavailable.")}</p>
      ) : editing && (canEdit || (post && canCollaborate && workspace.member.approver)) ? (
        post && previewsReady !== post.id ? (
          <p role="status">{copy("Loading workspace…")}</p>
        ) : (
          <TeamComposer
            key={post?.id ?? "new"}
            workspace={workspace}
            preview={preview}
            post={post}
            plannedDay={view.kind === "compose" ? view.day : undefined}
            slot={view.kind === "compose" ? view.slot : undefined}
            busy={busy}
            run={run}
            close={() => close(post)}
          />
        )
      ) : post ? (
        <fieldset disabled={busy}>
          <TeamPostView
            workspace={workspace}
            post={post}
            run={run}
            readOnly={!canCollaborate || webOnly}
            queue={
              view.kind === "post" &&
              !!view.review &&
              workspace.states.some((state) => state.id === post.stateId && state.kind === "review")
            }
            edit={() => onChange({ kind: "post", id: post.id, editing: true })}
          />
        </fieldset>
      ) : (
        <p>{copy("Workspace unavailable.")}</p>
      )}
    </div>
  );
}
