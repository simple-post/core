"use client";
import { useState } from "react";

import { useRouter, useSearchParams } from "next/navigation";

import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import { BackLink } from "@/components/back-link";
import { Navbar } from "@/components/navbar";
import { PostContentEditor } from "@/components/post-content-editor";
import { PostsDashboard } from "@/components/posts-dashboard";
import { AccountOptionsComponent } from "@/features/platform-options/account-options";
import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { PlannerCalendar } from "./calendar";
import { PostDetail } from "./detail";
import { PostEditor } from "./editor";
import { ReviewEmailSettings } from "./notification-settings";
import { TeamSettings } from "./settings";
import { WorkspaceSettingsLayout } from "./settings-layout";
import { workspaceHref, useWorkspaceIndex } from "./switcher";
import { TeamPosts } from "./team-posts";
import { json, request, type Run, type FileInfo, type Workspace } from "./types";

export function TeamScreen({
  id,
  postId,
  view,
  embedded = false,
}: {
  id: string;
  postId?: string;
  view: "dashboard" | "compose" | "edit" | "detail" | "settings";
  embedded?: boolean;
}) {
  const { copy } = useUiCopy();
  const router = useRouter();
  const params = useSearchParams();
  const { data: session } = useSession();
  const { current, refresh, pending, indexError } = useWorkspaceIndex();
  const path = "/api/v1/workspaces/" + encodeURIComponent(id);
  const query = useQuery({
    queryKey: ["team-workspace", session?.user.id, id],
    enabled: !!current,
    staleTime: 0,
    queryFn: () => request<Workspace>(copy, path),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const href = (route: string) => workspaceHref(route, id);
  const postHref = (key: string) => href("/posts/" + encodeURIComponent(key));
  const run: Run = async (cmd) => {
    setBusy(true);
    setError("");
    try {
      const result = await request<{ id: string | null; invitationEmailSent?: boolean }>(copy, path, json(cmd));
      if (cmd.action === "remove" && cmd.userId === session?.user.id) {
        await refresh();
        router.replace("/");
        return true;
      }
      await query.refetch({ throwOnError: true });
      if (cmd.action === "settings" || cmd.action === "remove" || cmd.action === "member") await refresh();
      if (cmd.action === "invite" || cmd.action === "resendInvite") {
        if (result.invitationEmailSent) toast.success(copy("Invitation email sent"));
        else toast.error(copy("Invitation saved. The email could not be sent. Try again from Members."));
      }
      if (cmd.action === "createPost" && result.id) router.push(postHref(result.id));
      return true;
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : copy("Could not save changes"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const w = current ? query.data : undefined;
  const message = error || indexError?.message || query.error?.message;
  const notice = message && (
    <p role="alert" className="mb-4 text-sm text-destructive">
      {message}{" "}
      <button
        className="underline"
        onClick={() => {
          void (indexError ? refresh() : query.refetch()).then(() => {
            setError("");
            setReload((n) => n + 1);
          });
        }}>
        {copy("Reload workspace")}
      </button>
    </p>
  );
  const item = w?.posts.find((p) => p.id === postId);
  const canEdit = w?.member.role !== "Viewer";
  if (view === "dashboard" && !w)
    return (
      <PostsDashboard
        calendar={
          notice || (
            <p role="status">{pending || current ? copy("Loading workspace…") : copy("Workspace unavailable.")}</p>
          )
        }>
        {null}
      </PostsDashboard>
    );
  if (view === "dashboard" && w) {
    return (
      <PostsDashboard
        calendar={
          <PlannerCalendar
            workspace={w}
            open={(key) => router.push(postHref(key))}
            create={
              canEdit ? (day) => router.push(href("/schedule?day=" + encodeURIComponent(day.toISOString()))) : undefined
            }
          />
        }>
        {notice}
        <TeamPosts
          workspace={w}
          selectedTab={params.get("tab")}
          setTab={(tab) => router.replace(href("/?tab=" + tab), { scroll: false })}
        />
      </PostsDashboard>
    );
  }
  if (view === "settings") {
    const sections = [
      { id: "general", label: copy("General") },
      { id: "members", label: copy("Members") },
      { id: "workflow", label: copy("Approval workflow") },
      ...(w?.files.length ? [{ id: "files", label: copy("Files") }] : []),
      { id: "notifications", label: copy("Notifications") },
    ];
    return (
      <WorkspaceSettingsLayout id={id} name={w?.name} color={w?.color} sections={w ? sections : []}>
        {notice}
        {w ? (
          <>
            <fieldset disabled={busy || w.member.role !== "Admin"}>
              <TeamSettings workspace={w} run={run} busy={busy || w.member.role !== "Admin"} actionError={error} />
            </fieldset>
            <ReviewEmailSettings workspace={w} run={run} busy={busy} />
          </>
        ) : (
          !notice && (
            <p role="status">{pending || current ? copy("Loading workspace…") : copy("Workspace unavailable.")}</p>
          )
        )}
      </WorkspaceSettingsLayout>
    );
  }
  const day = params.get("day");
  const plannedDay = day && Number.isFinite(Date.parse(day)) ? new Date(day) : undefined;
  const content = (
    <>
      {notice}
      {w ? (
        postId && !item ? (
          <p>{copy("Post unavailable.")}</p>
        ) : view === "detail" && item ? (
          <fieldset disabled={busy}>
            <PostDetail
              key={item.id}
              workspace={w}
              post={item}
              run={run}
              queue={params.get("review") === "1" && w.states.some((s) => s.id === item.stateId && s.kind === "review")}
              edit={() => router.push(href("/posts/" + item.id + "/edit"))}
            />
          </fieldset>
        ) : canEdit && (view === "compose" || view === "edit") ? (
          <fieldset disabled={busy}>
            <PostEditor
              key={`${item?.id ?? "draft"}:${reload}`}
              workspace={w}
              post={item}
              plannedDay={plannedDay}
              ContentEditor={PostContentEditor}
              renderAccountOptions={(props) => <AccountOptionsComponent {...props} />}
              uploadFile={(file) =>
                request<FileInfo>(copy, `${path}/files?name=${encodeURIComponent(file.name)}`, {
                  method: "POST",
                  body: file,
                })
              }
              run={run}
              close={() => router.push(item ? postHref(item.id) : href("/"))}
            />
          </fieldset>
        ) : (
          <p>{copy("Workspace unavailable.")}</p>
        )
      ) : (
        <p role="status">
          {!pending && !current ? copy("Workspace unavailable.") : query.isError ? null : copy("Loading workspace…")}
        </p>
      )}
    </>
  );
  if (embedded) return content;
  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      <main className="mx-auto max-w-6xl px-[clamp(18px,4vw,48px)] py-6">
        <BackLink
          href={view === "edit" && postId ? postHref(postId) : href("/")}
          label={view === "edit" ? copy("Back to post") : copy("Back to posts")}
        />
        {view === "edit" && <h1 className="my-6 text-xl font-semibold tracking-tight">{copy("Edit post")}</h1>}
        <div className="mt-4">{content}</div>
      </main>
    </div>
  );
}
