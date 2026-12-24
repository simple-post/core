import { useCallback, useEffect, useMemo, useState } from "react";

import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { PostsDashboardBody } from "@/components/visual/posts-dashboard";
import { PlannerCalendar } from "@/components/workspaces/calendar";
import { PostDetail } from "@/components/workspaces/detail";
import { PostEditor } from "@/components/workspaces/editor";
import { TeamPosts } from "@/components/workspaces/team-posts";
import type { FileInfo, Run, Workspace } from "@/components/workspaces/types";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { AccountOptionsView, type PinterestBoard } from "@/features/platform-options/account-options-view";
import { manualMentions } from "@/features/platform-options/people-tags";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { TikTokCreatorInfo } from "@/lib/tiktok/creator-info";

import { callTool, hostFileUpload } from "./host";
import { useTeamFilePreviews } from "./team-file-previews";

import type { App } from "@modelcontextprotocol/ext-apps";

export type TeamView =
  | { kind: "compose"; day?: Date }
  | { kind: "post"; id: string; review?: boolean; editing?: boolean };

export function useTeamWorkspace(app: App, workspaceId?: string) {
  return useQuery({
    queryKey: ["mcp-team-workspace", workspaceId],
    enabled: Boolean(workspaceId),
    staleTime: 0,
    queryFn: () => callTool<Workspace>(app, "get_simplepost_team_workspace", { workspaceId }, "_meta"),
  });
}

export function WidgetTeamWorkspace({
  app,
  workspaceId,
  appOrigin,
  canCollaborate,
  instagramPublishing = false,
  instagramAdvanced = false,
  view,
  onChange,
}: {
  app: App;
  workspaceId: string;
  appOrigin: string;
  canCollaborate: boolean;
  instagramPublishing?: boolean;
  instagramAdvanced?: boolean;
  view: TeamView | null;
  onChange: (view: TeamView | null) => void;
}) {
  const { copy } = useUiCopy();
  const [tab, setTab] = useState("drafts");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const query = useTeamWorkspace(app, workspaceId);
  const files = useTeamFilePreviews(app, workspaceId);
  const upload = hostFileUpload();
  const accounts = useMemo(
    () => (query.data?.accounts ?? []).map((account) => ({ ...account, email: null })),
    [query.data?.accounts],
  );
  const outboundAccounts = useMemo(
    () => accounts.filter((account) => account.outboundMentionsEnabled).map((account) => manualMentions(account)),
    [accounts],
  );
  const loadBoards = useCallback(
    async (accountId: string) => {
      const data = await callTool<{ boards: PinterestBoard[] }>(app, "read_post_editor_options", {
        operation: { kind: "boards", accountId, workspaceId },
      });
      return data.boards;
    },
    [app, workspaceId],
  );
  const loadTikTokCreator = useCallback(
    async (accountId: string) => {
      const data = await callTool<{ creatorInfo: TikTokCreatorInfo }>(app, "read_post_editor_options", {
        operation: { kind: "tiktok", accountId, workspaceId },
      });
      return data.creatorInfo;
    },
    [app, workspaceId],
  );

  const viewedPost = view?.kind === "post" ? query.data?.posts.find((item) => item.id === view.id) : undefined;
  const previewFile = files.preview;
  useEffect(() => {
    if (!viewedPost) return;
    const variants = [...viewedPost.variants, ...viewedPost.reviews.flatMap((review) => review.snapshot.variants)];
    for (const variant of variants) {
      if (variant.thumbnailFileId) previewFile(variant.thumbnailFileId);
      for (const id of variant.fileIds) previewFile(id);
      for (const segment of variant.thread ?? []) {
        for (const id of segment.fileIds ?? []) previewFile(id);
      }
    }
  }, [previewFile, viewedPost]);
  const workspace = query.data && {
    ...query.data,
    files: query.data.files.map((file) => ({ ...file, url: files.urls[file.id] ?? file.url })),
  };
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

  if (view) {
    const editing = view.kind === "compose" || view.editing;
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
          <fieldset disabled={busy}>
            <PostEditor
              key={post?.id ?? "new"}
              workspace={workspace}
              post={post}
              onPreviewFile={previewFile}
              plannedDay={view.kind === "compose" ? view.day : undefined}
              run={run}
              instagramPublishing={instagramPublishing}
              close={() => onChange(post ? { kind: "post", id: post.id } : null)}
              renderAccountOptions={(props) => (
                <AccountOptionsView
                  {...props}
                  accounts={accounts}
                  outbound={outboundAccounts}
                  loadBoards={loadBoards}
                  loadTikTokCreator={loadTikTokCreator}
                  allowThumbnailUpload={!!upload}
                  instagramAdvanced={instagramAdvanced}
                  instagramPublishing={instagramPublishing}
                />
              )}
              uploadFile={async (file) => {
                if (!upload) throw new Error(copy("Open in web app"));
                const saved = await callTool<FileInfo>(app, "upload_workspace_file", {
                  workspaceId,
                  file: await upload(file),
                  filename: file.name,
                  mimeType: file.type || undefined,
                });
                const url = URL.createObjectURL(file);
                files.remember(saved.id, url);
                return { ...saved, url };
              }}
            />
          </fieldset>
        ) : post ? (
          <fieldset disabled={busy}>
            <PostDetail
              key={post.id}
              workspace={workspace}
              post={post}
              run={run}
              readOnly={!canCollaborate}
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
  return (
    <PostsDashboardBody
      calendar={
        <PlannerCalendar
          workspace={workspace}
          open={(id) => onChange({ kind: "post", id })}
          create={canEdit ? (day) => onChange({ kind: "compose", day }) : undefined}
        />
      }>
      <TeamPosts workspace={workspace} selectedTab={tab} setTab={setTab} />
    </PostsDashboardBody>
  );
}
