import { useEffect, useRef, useState } from "react";

import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { PostsDashboardBody } from "@/components/visual/posts-dashboard";
import { PlannerCalendar } from "@/components/workspaces/calendar";
import { PostDetail } from "@/components/workspaces/detail";
import { PostEditor } from "@/components/workspaces/editor";
import { TeamPosts } from "@/components/workspaces/team-posts";
import type { FileInfo, Run, Workspace } from "@/components/workspaces/types";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { callTool } from "./host";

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
  const [tab, setTab] = useState("drafts");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const query = useTeamWorkspace(app, workspaceId);
  const objectUrls = useRef(new Map<string, string>());
  useEffect(() => {
    const urls = objectUrls.current;
    return () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);
  const [uploadedFiles, setUploadedFiles] = useState<Record<string, string>>({});

  const workspace = query.data && {
    ...query.data,
    files: query.data.files.map((file) => ({ ...file, url: uploadedFiles[file.id] ?? file.url })),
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
      const result = await callTool<{ postId?: string }>(app, "update_workspace_post", { workspaceId, command });
      await query.refetch();
      if ((command.action === "createPost" || command.action === "edit") && result.postId)
        onChange({ kind: "post", id: result.postId });
      return true;
    } catch (error_) {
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
        ) : editing && canEdit ? (
          <fieldset disabled={busy}>
            <PostEditor
              key={post?.id ?? "new"}
              workspace={workspace}
              post={post}
              plannedDay={view.kind === "compose" ? view.day : undefined}
              run={run}
              close={() => onChange(post ? { kind: "post", id: post.id } : null)}
              uploadFile={async (file) => {
                const host = (
                  window as Window & {
                    openai?: {
                      uploadFile?: (file: File) => Promise<{ fileId: string }>;
                      getFileDownloadUrl?: (input: { fileId: string }) => Promise<{ downloadUrl: string }>;
                    };
                  }
                ).openai;
                if (!host?.uploadFile || !host.getFileDownloadUrl) throw new Error(copy("Open in web app"));
                const { fileId } = await host.uploadFile(file);
                const { downloadUrl } = await host.getFileDownloadUrl({ fileId });
                const saved = await callTool<FileInfo>(app, "upload_workspace_file", {
                  workspaceId,
                  file: {
                    file_id: fileId,
                    download_url: downloadUrl,
                    file_name: file.name,
                    mime_type: file.type || undefined,
                  },
                  filename: file.name,
                  mimeType: file.type || undefined,
                });
                const url = URL.createObjectURL(file);
                objectUrls.current.set(saved.id, url);
                setUploadedFiles((files) => ({ ...files, [saved.id]: url }));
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
