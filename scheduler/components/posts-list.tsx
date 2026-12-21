"use client";

import { useState } from "react";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { toast } from "sonner";

import { PostMetricsInline } from "@/components/analytics/post-metrics-inline";
import { SchedulePostDialog } from "@/components/schedule-post-dialog";
import { PostCategoryBadge } from "@/components/scheduling/post-category-badge";
import { TikTokRecoveryNotice } from "@/components/tiktok-recovery-notice";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PostCardView } from "@/components/visual/post-card";
import { PostCardActions } from "@/components/visual/post-card-actions";
import { postCardAccounts, postCardDateLabel } from "@/components/visual/post-card-summary";
import { EmptyPosts } from "@/components/visual/posts-dashboard";
import { PostListFooter } from "@/components/visual/posts-pagination";
import { useAccounts } from "@/hooks/use-accounts";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { useMoveToDraft } from "@/hooks/use-move-to-draft";
import { useDeletePost, useSubmitPost } from "@/hooks/use-mutations";
import { usePaginatedPosts, type PostsListType } from "@/hooks/use-posts";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { logClientError } from "@/lib/logger/client";
import { disconnectedPublications } from "@/lib/posting/published-links";
import { getTikTokPostRecovery } from "@/lib/posting/tiktok-recovery";
import { webAccountOptions } from "@/lib/scheduling/web-options";
import type { SocialPost, ConnectedAccount } from "@/types";

interface PostsListProps {
  type: PostsListType;
  page: number;
  onPageChange: (page: number) => void;
  pageSize: number;
  onPageSizeChange: (pageSize: number) => void;
  onPostDeleted?: () => void;
  /** BIGBANG category filter: a category id, "none" for uncategorized, or null for all. */
  category?: string | null;
  /** BIGBANG: show each post's category on its card. */
  showCategory?: boolean;
}

export function PostsList({
  type,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  onPostDeleted,
  category = null,
  showCategory = false,
}: PostsListProps) {
  const { data, isLoading: postsLoading, isFetching } = usePaginatedPosts(type, page, pageSize, category);
  const { data: accounts = [], isLoading: accountsLoading } = useAccounts();

  const posts = data?.posts ?? [];
  const pagination = data?.pagination;
  const loading = postsLoading || accountsLoading;

  if (loading) {
    return <PostsListSkeleton />;
  }

  if (posts.length === 0) return <EmptyPosts type={type} />;

  return (
    <div className="space-y-4">
      {type === "failed" && posts.filter((post) => getTikTokPostRecovery(post)).length > 1 && (
        <TikTokRecoveryNotice posts={posts} />
      )}
      <div className={`space-y-4 flex flex-col ${isFetching ? "opacity-70" : ""}`}>
        {posts.map((post: SocialPost) => (
          <PostCard
            key={post.id}
            post={post}
            accounts={accounts}
            onDeleted={onPostDeleted}
            showCategory={showCategory}
          />
        ))}
      </div>

      <PostListFooter
        pagination={pagination}
        pageSize={pageSize}
        onPageChange={onPageChange}
        onPageSizeChange={(size) => {
          onPageSizeChange(size);
          onPageChange(1);
        }}
        isFetching={isFetching}
      />
    </div>
  );
}

function PostCard({
  post,
  accounts,
  onDeleted,
  showCategory,
}: {
  post: SocialPost;
  accounts: ConnectedAccount[];
  onDeleted?: () => void;
  showCategory: boolean;
}) {
  const { copy, locale } = useUiCopy();
  const { hasFeature } = useFeatures();
  const readOnly = useWorkspaceReadOnly();
  const router = useRouter();
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showScheduleDialog, setShowScheduleDialog] = useState(false);
  const moveToDraft = useMoveToDraft(post);
  const deletePostMutation = useDeletePost();
  const submitPostMutation = useSubmitPost();

  // Get accounts for this post
  const postAccounts = accounts.filter((acc) => post.accountIds.includes(acc.id));

  const summary = postCardAccounts(postAccounts);
  const disconnected = disconnectedPublications(post);
  if (disconnected.length > 0) {
    summary.platforms = [...new Set([...summary.platforms, ...disconnected.map((item) => item.platform)])];
    summary.accountLabels.push(copy("Disconnected account"));
  }

  const hasMedia = post.media.length > 0;
  const isDraft = post.status === "draft";
  const isScheduled = post.status === "scheduled";

  const handleDelete = async () => {
    try {
      await deletePostMutation.mutateAsync(post.id);
      setShowDeleteDialog(false);
      if (onDeleted) {
        onDeleted();
      }
    } catch (error) {
      logClientError(error, "Failed to delete post", { postId: post.id });
      toast.error(copy("Failed to delete post. Please try again."));
    }
  };

  const handlePostNow = async () => {
    const toastId = toast.loading(copy("Posting draft..."));

    try {
      const data = await submitPostMutation.mutateAsync({
        mode: "edit",
        postId: post.id,
        body: {
          message: post.message,
          accountIds: post.accountIds,
          postingMode: "now",
          accountOptions: webAccountOptions(post.accountOptions, postAccounts),
          expectedUpdatedAt: post.updatedAt ? new Date(post.updatedAt).toISOString() : undefined,
          accountOverrides: post.accountOverrides,
          repost: {
            enabled: post.repostEnabled === true,
            delayHours: post.repostDelayHours ?? 12,
          },
          ...(hasFeature("BIGBANG") && post.firstCommentEnabled
            ? {
                firstComment: {
                  enabled: true,
                  text: post.firstCommentText ?? "",
                  delayMinutes: post.firstCommentDelayMinutes ?? 0,
                },
              }
            : {}),
          media: post.media,
          thread: post.thread,
          quotePostId: post.quotePostId ?? null,
        },
      });

      const allSucceeded = data.postingResults?.every((result) => result.success) ?? false;
      if (data.post?.status === "scheduled") {
        toast.info(copy("Your post is saved. Another attempt is scheduled automatically."), { id: toastId });
      } else if (allSucceeded) {
        toast.success(copy("Draft posted."), { id: toastId });
      } else {
        toast.error(copy("Draft could not be posted to every account."), { id: toastId });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : copy("Failed to post draft.");
      logClientError(error, "Failed to post draft", { postId: post.id });
      toast.error(message, { id: toastId });
    }
  };

  return (
    <>
      <Link href={`/posts/${post.id}`}>
        <PostCardView
          onImageError={(event) => {
            const target = event.currentTarget;
            if (!target.src.endsWith("/placeholder.jpg")) target.src = "/placeholder.jpg";
          }}
          post={post}
          {...summary}
          metrics={
            <>
              {showCategory && post.category ? <PostCategoryBadge category={post.category} className="mt-2" /> : null}
              {post.status === "scheduled" &&
                postAccounts
                  .filter((account) => account.credentialStatus?.severity === "error")
                  .map((account) => (
                    <p key={account.id} className="text-sm text-destructive wrap-anywhere">
                      {copy("Check connection")} · {copy("Personal Workspace")} ·{" "}
                      <bdi>
                        {account.platform} · {account.username || account.displayName}
                      </bdi>
                    </p>
                  ))}
              {Object.values(post.accountResults ?? {}).some(
                (r) => r.platform === "tiktok" && r.platformData?.status === "FAILED",
              ) && <p className="text-sm text-destructive">{copy("TikTok could not process the media")}</p>}
              <PostMetricsInline analytics={post.analytics} />
            </>
          }
          dateLabel={postCardDateLabel(post, locale, copy)}
          actions={
            readOnly ? undefined : (
              <PostCardActions
                onMoveToDraft={moveToDraft}
                status={post.status}
                onPublish={() => void handlePostNow()}
                onSchedule={post.workspaceReviewId ? undefined : () => setShowScheduleDialog(true)}
                onEdit={post.workspaceReviewId ? undefined : () => router.push(`/posts/${post.id}/edit`)}
                onQuote={() => router.push(`/schedule?quotePostId=${encodeURIComponent(post.id)}`)}
                onDelete={() => setShowDeleteDialog(true)}
                publishing={submitPostMutation.isPending}
              />
            )
          }
        />
      </Link>

      <TikTokRecoveryNotice posts={[post]} />

      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy("Delete Post?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {isDraft
                ? hasMedia
                  ? copy(
                      "This will permanently delete this draft and all associated media files. This action cannot be undone.",
                    )
                  : copy("This will permanently delete this draft. This action cannot be undone.")
                : hasMedia
                  ? copy(
                      "This will permanently delete this post and all associated media files. This action cannot be undone.",
                    )
                  : copy("This will permanently delete this post. This action cannot be undone.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletePostMutation.isPending}>{copy("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              disabled={deletePostMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {deletePostMutation.isPending ? copy("Deleting...") : copy("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {!post.workspaceReviewId && (isScheduled || isDraft) && (
        <SchedulePostDialog post={post} open={showScheduleDialog} onOpenChange={setShowScheduleDialog} />
      )}
    </>
  );
}

function PostsListSkeleton() {
  const { copy } = useUiCopy();
  return (
    <div className="border border-border rounded-2xl p-12 bg-card">
      <div className="flex flex-col items-center justify-center gap-3">
        <div className="w-7 h-7 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
          {copy("Loading posts…")}
        </p>
      </div>
    </div>
  );
}
