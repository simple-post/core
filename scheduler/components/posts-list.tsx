"use client";

import { useState } from "react";

import Link from "next/link";

import { Trash2, Edit, CalendarClock, Quote, Send } from "lucide-react";
import { toast } from "sonner";

import { PostMetricsInline } from "@/components/analytics/post-metrics-inline";
import { SchedulePostDialog } from "@/components/schedule-post-dialog";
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
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyPosts } from "@/components/visual/posts-dashboard";
import { PostListFooter } from "@/components/visual/posts-pagination";
import { postCardAccounts, postCardDateLabel } from "@/components/visual/post-card-summary";
import { PostCardView } from "@/components/visual/post-card";
import { useAccounts } from "@/hooks/use-accounts";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useDeletePost, useSubmitPost } from "@/hooks/use-mutations";
import { usePaginatedPosts, type PostsListType } from "@/hooks/use-posts";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { logClientError } from "@/lib/logger/client";
import { getTikTokPostRecovery } from "@/lib/posting/tiktok-recovery";
import type { SocialPost, ConnectedAccount } from "@/types";

interface PostsListProps {
  type: PostsListType;
  page: number;
  onPageChange: (page: number) => void;
  pageSize: number;
  onPageSizeChange: (pageSize: number) => void;
  onPostDeleted?: () => void;
}

export function PostsList({ type, page, pageSize, onPageChange, onPageSizeChange, onPostDeleted }: PostsListProps) {
  const { data, isLoading: postsLoading, isFetching } = usePaginatedPosts(type, page, pageSize);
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
          <PostCard key={post.id} post={post} accounts={accounts} onDeleted={onPostDeleted} />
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
}: {
  post: SocialPost;
  accounts: ConnectedAccount[];
  onDeleted?: () => void;
}) {
  const { copy, locale } = useUiCopy();
  const readOnly = useWorkspaceReadOnly();
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showScheduleDialog, setShowScheduleDialog] = useState(false);
  const deletePostMutation = useDeletePost();
  const submitPostMutation = useSubmitPost();

  // Get accounts for this post
  const postAccounts = accounts.filter((acc) => post.accountIds.includes(acc.id));

  const hasMedia = post.media.length > 0;
  const isDraft = post.status === "draft";
  const isScheduled = post.status === "scheduled";
  const isFailed = post.status === "failed";
  const canQuote = isScheduled || post.status === "published";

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
          accountOptions: post.accountOptions,
          accountOverrides: post.accountOverrides,
          repost: {
            enabled: post.repostEnabled === true,
            delayHours: post.repostDelayHours ?? 12,
          },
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
          {...postCardAccounts(postAccounts)}
          metrics={<PostMetricsInline analytics={post.analytics} />}
          dateLabel={postCardDateLabel(post, locale, copy)}
          actions={
            readOnly ? undefined : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="flex-shrink-0 h-8 w-8 p-0"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}>
                    <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z"
                      />
                    </svg>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {isDraft && (
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        void handlePostNow();
                      }}
                      disabled={submitPostMutation.isPending}
                      className="cursor-pointer">
                      <Send className="h-4 w-4 me-2" />
                      {submitPostMutation.isPending ? copy("Posting...") : copy("Post Now")}
                    </DropdownMenuItem>
                  )}
                  {!post.workspaceReviewId && (isScheduled || isDraft) && (
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setShowScheduleDialog(true);
                      }}
                      className="cursor-pointer">
                      <CalendarClock className="h-4 w-4 me-2" />
                      {isScheduled ? copy("Reschedule") : copy("Schedule")}
                    </DropdownMenuItem>
                  )}
                  {!post.workspaceReviewId && (isScheduled || isDraft || isFailed) && (
                    <Link href={`/posts/${post.id}/edit`}>
                      <DropdownMenuItem
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                        className="cursor-pointer">
                        <Edit className="h-4 w-4 me-2" />
                        {isFailed ? copy("Edit and Retry") : copy("Edit")}
                      </DropdownMenuItem>
                    </Link>
                  )}
                  {canQuote && (
                    <Link href={`/schedule?quotePostId=${post.id}`}>
                      <DropdownMenuItem
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                        className="cursor-pointer">
                        <Quote className="h-4 w-4 me-2" />
                        {copy("Quote")}{" "}
                      </DropdownMenuItem>
                    </Link>
                  )}
                  <DropdownMenuItem
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setShowDeleteDialog(true);
                    }}
                    className="text-destructive focus:text-destructive cursor-pointer">
                    <Trash2 className="h-4 w-4 me-2" />
                    {copy("Delete")}{" "}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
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
