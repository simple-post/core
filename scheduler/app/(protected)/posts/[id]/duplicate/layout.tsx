"use client";

import type React from "react";
import { use } from "react";

import { buildExistingPostDraft } from "@/components/edit-post-draft";
import { PostDraftProvider } from "@/components/post-draft-context";
import { ComposerScheduleProvider } from "@/components/scheduling/composer-schedule";
import { UnsavedPostChanges } from "@/components/unsaved-changes";
import { workspaceDraftFromPost } from "@/components/workspaces/composer-draft";
import { deliveryStatus } from "@/components/workspaces/types";
import { useTeamWorkspace } from "@/components/workspaces/use-team-workspace";
import { useAccounts } from "@/hooks/use-accounts";
import { useFeatures } from "@/hooks/use-features";
import { usePost } from "@/hooks/use-posts";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { publishedDestinations } from "@/lib/posting/published-destinations";

/**
 * Keeps the duplicated post's draft above the composer and its customize pages,
 * so moving between them keeps unsaved changes.
 */
export default function DuplicatePostLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const workspace = useWorkspaceScope().id;
  return workspace ? (
    <TeamCopy workspace={workspace} id={id}>
      {children}
    </TeamCopy>
  ) : (
    <PersonalCopy id={id}>{children}</PersonalCopy>
  );
}
function TeamCopy({ workspace, id, children }: { workspace: string; id: string; children: React.ReactNode }) {
  const { copy } = useUiCopy();
  const { hasFeature, isPending } = useFeatures();
  const { data, isLoading } = useTeamWorkspace(workspace).query;
  const post = data?.posts.find((p) => p.id === id);
  if (isLoading || isPending) return <p role="status">{copy("Loading workspace…")}</p>;
  const recyclable = !!post && ["published", "failed"].includes(deliveryStatus(post));
  if (!hasFeature("BIGBANG") || !data || !recyclable || data.member.role === "Viewer")
    return <p>{copy("Post unavailable.")}</p>;
  const draft = workspaceDraftFromPost(workspace, data.files, post);
  return (
    <PostDraftProvider
      key={post.id}
      workspaceId={workspace}
      initialDraft={{
        ...draft,
        postingMode: "draft",
        scheduledDate: "",
        scheduledTime: "",
        planning: { dueAt: "", categoryId: post.categoryId },
      }}>
      <UnsavedPostChanges path={`/posts/${post.id}/duplicate`}>{children}</UnsavedPostChanges>
    </PostDraftProvider>
  );
}
function PersonalCopy({ id, children }: { id: string; children: React.ReactNode }) {
  const { hasFeature, isPending } = useFeatures();
  const { data: post } = usePost(id);

  const { data: accounts = [], isLoading } = useAccounts();
  if (!post) return children;
  if (isPending || isLoading) return null;
  const draft = buildExistingPostDraft(publishedDestinations(post, accounts), "duplicate");
  if (hasFeature("BIGBANG")) draft.postingMode = "draft";

  return (
    <PostDraftProvider key={post.id} initialDraft={draft}>
      <ComposerScheduleProvider post={post} duplicate>
        <UnsavedPostChanges path={`/posts/${id}/duplicate`}>{children}</UnsavedPostChanges>
      </ComposerScheduleProvider>
    </PostDraftProvider>
  );
}
