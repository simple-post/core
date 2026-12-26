"use client";

import type React from "react";
import { use, useEffect } from "react";

import { useRouter } from "next/navigation";

import { buildExistingPostDraft, getExistingPostMode } from "@/components/edit-post-draft";
import { PostDraftProvider } from "@/components/post-draft-context";
import { ComposerScheduleProvider } from "@/components/scheduling/composer-schedule";
import { UnsavedPostChanges } from "@/components/unsaved-changes";
import { workspaceDraftFromPost } from "@/components/workspaces/composer-draft";
import { useTeamWorkspace } from "@/components/workspaces/use-team-workspace";
import { usePost } from "@/hooks/use-posts";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";

/**
 * Keeps the edited post's draft above the composer and its customize pages,
 * so moving between them keeps unsaved changes. Personal and team posts use
 * the same draft; a team post is converted from its saved variants.
 */
export default function EditPostLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const workspace = useWorkspaceScope().id;
  return workspace ? (
    <WorkspaceEditLayout key={workspace} id={id} workspace={workspace}>
      {children}
    </WorkspaceEditLayout>
  ) : (
    <PersonalEditLayout id={id}>{children}</PersonalEditLayout>
  );
}
function PersonalEditLayout({ children, id }: { children: React.ReactNode; id: string }) {
  const router = useRouter();
  const { data: post } = usePost(id);
  const blocked = post?.status === "failed" && post.needsReconciliation;

  // Protect direct visits to both the retry form and account customization.
  useEffect(() => {
    if (blocked) router.replace("/posts/" + id);
  }, [blocked, id, router]);

  if (blocked) return null;
  if (!post) return children;

  return (
    <PostDraftProvider key={post.id} initialDraft={buildExistingPostDraft(post, getExistingPostMode(post))}>
      <ComposerScheduleProvider post={post}>
        <UnsavedPostChanges path={`/posts/${id}/edit`}>{children}</UnsavedPostChanges>
      </ComposerScheduleProvider>
    </PostDraftProvider>
  );
}
function WorkspaceEditLayout({
  children,
  id,
  workspace,
}: {
  children: React.ReactNode;
  id: string;
  workspace: string;
}) {
  const { data } = useTeamWorkspace(workspace).query;
  const post = data?.posts.find((item) => item.id === id);

  if (!data || !post) return children;

  // The provider reads the initial draft once, so later refetches keep unsaved edits.
  return (
    <PostDraftProvider
      key={post.id}
      workspaceId={workspace}
      initialDraft={workspaceDraftFromPost(workspace, data.files, post)}>
      <UnsavedPostChanges path={`/posts/${id}/edit`}>{children}</UnsavedPostChanges>
    </PostDraftProvider>
  );
}
