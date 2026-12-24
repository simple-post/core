"use client";
import { useState } from "react";

import { useRouter, useSearchParams } from "next/navigation";

import { Feature } from "@prisma/client";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { BackLink } from "@/components/back-link";
import { Navbar } from "@/components/navbar";
import { PostInspiration } from "@/components/post-inspiration";
import { PostsDashboard } from "@/components/posts-dashboard";
import { BigBangSchedulePicker } from "@/components/scheduling/bigbang-schedule-picker";
import { CategoryFilterChips } from "@/components/scheduling/category-filter-chips";
import { PostCategoryBadge } from "@/components/scheduling/post-category-badge";
import { SchedulingSettings } from "@/components/scheduling/scheduling-settings";
import { SharePost } from "@/components/share-post";
import { Button } from "@/components/ui/button";
import { deliveryStatus } from "@/components/workspaces/types";
import { useFeatures } from "@/hooks/use-features";
import { useCategories } from "@/hooks/use-scheduling";
import { useSession } from "@/lib/auth/auth-client";
import { buildDashboardHref, resolveCategoryFilter } from "@/lib/category-filter";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { parseSlotPrefill, slotCreateHref } from "@/lib/scheduling/slot-link";

import { PostDetail } from "./detail";
import { TeamSettings } from "./settings";
import { WorkspaceSettingsLayout } from "./settings-layout";
import { workspaceHref } from "./switcher";
import { TeamPosts } from "./team-posts";
import { json, request, type Run } from "./types";
import { teamWorkspacePath, useTeamWorkspace } from "./use-team-workspace";
import { WorkspaceCalendar } from "./workspace-calendar";
import { WorkspacePostForm } from "./workspace-post-form";

export function TeamScreen({
  id,
  postId,
  view,
  embedded = false,
  recycleId,
}: {
  id: string;
  postId?: string;
  recycleId?: string;
  view: "dashboard" | "compose" | "edit" | "detail" | "settings";
  embedded?: boolean;
}) {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();
  const router = useRouter();
  const params = useSearchParams();
  const { data: session } = useSession();
  const features = useFeatures();
  const bigBang = features.hasFeature(Feature.BIGBANG);
  const { current, refresh, pending, indexError, query } = useTeamWorkspace(id);
  const path = teamWorkspacePath(id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const href = (route: string) => workspaceHref(route, id);
  const postHref = (key: string) => href("/posts/" + encodeURIComponent(key));
  const run: Run = async (cmd) => {
    setBusy(true);
    setError("");
    try {
      const result = await request<{ id: string | null; deliveryError?: string; invitationEmailSent?: boolean }>(
        copy,
        path,
        json(cmd),
      );
      if (cmd.action === "deleteWorkspace" || (cmd.action === "remove" && cmd.userId === session?.user.id)) {
        await refresh();
        router.replace("/");
        return true;
      }
      if (cmd.action === "deletePost") router.replace(href("/"));
      if (bigBang) void queryClient.invalidateQueries({ queryKey: ["posting-slots", "next"] });
      await query.refetch({ throwOnError: true });
      if (cmd.action === "settings" || cmd.action === "remove" || cmd.action === "member") await refresh();
      if (cmd.action === "invite" || cmd.action === "resendInvite") {
        if (result.invitationEmailSent) toast.success(copy("Invitation email sent"));
        else toast.error(copy("Invitation saved. The email could not be sent. Try again from Members."));
      }
      if (result.deliveryError) toast.error(result.deliveryError);
      if (cmd.action === "createPost" && result.id) router.push(postHref(result.id));
      return true;
    } catch (error_) {
      if (cmd.action === "approve" || cmd.action === "decide") void query.refetch();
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
  const categories = useCategories(id, bigBang && (view === "dashboard" || (view === "detail" && !!item?.categoryId)));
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
    const filter = bigBang ? resolveCategoryFilter(params.get("category"), categories.data) : null;
    const filtered = filter
      ? {
          ...w,
          posts: w.posts.filter((post) => (post.categoryId ?? "none") === filter),
          threadsScheduleMarkers: filter === "none" ? w.threadsScheduleMarkers : [],
        }
      : w;
    return (
      <PostsDashboard
        calendar={
          <>
            {bigBang && !!categories.data?.length && (
              <CategoryFilterChips
                categories={categories.data}
                value={filter}
                onChange={(category) => router.replace(buildDashboardHref(params, { category }), { scroll: false })}
              />
            )}
            <WorkspaceCalendar
              categoryFilter={filter}
              workspace={filtered}
              open={(key) => router.push(postHref(key))}
              create={
                canEdit
                  ? (day, slot) => {
                      const route = slot
                        ? slotCreateHref({
                            slotId: "1",
                            bigbang: bigBang,
                            category: filter,
                            accountIds: slot.accountIds,
                            platforms: slot.platforms,
                          }) + "&"
                        : "/schedule?";
                      router.push(href(route + "day=" + encodeURIComponent(day.toISOString())));
                    }
                  : undefined
              }
            />
            {canEdit && <PostInspiration workspace={id} />}
          </>
        }>
        {notice}
        <TeamPosts
          key={filter}
          workspace={filtered}
          selectedTab={params.get("tab")}
          setTab={(tab) => router.replace(buildDashboardHref(params, { tab }), { scroll: false })}
        />
      </PostsDashboard>
    );
  }
  if (view === "settings") {
    const sections = [
      { id: "general", label: copy("General") },
      { id: "members", label: copy("Members") },

      ...(w?.files.length ? [{ id: "files", label: copy("Files") }] : []),
      ...(bigBang && w
        ? [
            { id: "posting-slots", label: copy("Posting slots") },
            { id: "categories", label: copy("Categories") },
          ]
        : []),
    ];
    return (
      <WorkspaceSettingsLayout id={id} name={w?.name} color={w?.color} sections={w ? sections : []}>
        {notice}
        {w ? (
          <>
            <fieldset disabled={busy || w.member.role !== "Admin"}>
              <TeamSettings workspace={w} run={run} busy={busy || w.member.role !== "Admin"} actionError={error} />
            </fieldset>
            {/* Outside the fieldset: members can still open and read these, only admins can edit. */}
            {bigBang && (
              <div className="mt-5 space-y-5">
                <SchedulingSettings workspaceId={w.id} canEdit={w.member.role === "Admin"} advanced />
              </div>
            )}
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
            {bigBang && canEdit && ["published", "failed"].includes(deliveryStatus(item)) && (
              <Button
                variant="outline"
                size="sm"
                className="mb-3"
                onClick={() => router.push(href("/posts/" + item.id + "/duplicate"))}>
                {copy("Recycle")}
              </Button>
            )}
            {bigBang && (
              <PostCategoryBadge className="mb-3" category={categories.data?.find((c) => c.id === item.categoryId)} />
            )}
            <PostDetail
              renderPicker={
                bigBang
                  ? (props) => (
                      <BigBangSchedulePicker
                        {...props}
                        workspaceId={w.id}
                        scheduling={{ categoryId: item.categoryId ?? null }}
                        accounts={item.variants.flatMap((v) =>
                          v.accountId ? [{ id: v.accountId, platform: v.platform }] : [],
                        )}
                      />
                    )
                  : undefined
              }
              shareAction={<SharePost postId={item.id} workspaceId={w.id} admin={w.member.role === "Admin"} />}
              key={item.id}
              workspace={w}
              post={item}
              run={run}
              queue={params.get("review") === "1" && w.states.some((s) => s.id === item.stateId && s.kind === "review")}
              edit={() => router.push(href("/posts/" + item.id + "/edit"))}
            />
          </fieldset>
        ) : (canEdit && view === "compose") || (view === "edit" && item && (canEdit || w.member.approver)) ? (
          features.isPending && params.has("slot") ? (
            <p role="status">{copy("Loading workspace…")}</p>
          ) : (
            <WorkspacePostForm
              key={`${item?.id ?? "draft"}:${reload}`}
              workspace={w}
              post={item}
              recycle={w.posts.find((p) => p.id === recycleId)}
              plannedDay={plannedDay}
              slot={bigBang && params.get("slot") === "1" ? parseSlotPrefill((name) => params.get(name)) : undefined}
              busy={busy}
              run={run}
              close={() => router.push(item ? postHref(item.id) : href("/"))}
            />
          )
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
