"use client";

import { use } from "react";

import Link from "next/link";

import { BackLink } from "@/components/back-link";
import { Navbar } from "@/components/navbar";
import { PostForm } from "@/components/post-form";
import { Button } from "@/components/ui/button";
import { UiCopy } from "@/components/ui-copy";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { useFeatures } from "@/hooks/use-features";
import { usePost } from "@/hooks/use-posts";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function DuplicatePostPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const workspace = useWorkspaceScope().id;
  return workspace ? (
    <TeamScreen key={workspace} id={workspace} view="compose" recycleId={id} />
  ) : (
    <PersonalCopy id={id} />
  );
}
function PersonalCopy({ id }: { id: string }) {
  const { copy } = useUiCopy();
  const { hasFeature } = useFeatures();
  const { data: post, isLoading } = usePost(id);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <div className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-12">
          <div className="animate-pulse space-y-4">
            <div className="h-8 bg-secondary rounded w-1/4" />
            <div className="h-64 bg-secondary rounded" />
            <div className="h-32 bg-secondary rounded" />
          </div>
        </div>
      </div>
    );
  }

  if (!post) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <div className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-12">
          <div className="text-center space-y-4">
            <h1 className="text-2xl font-semibold">{copy("Post not found")}</h1>
            <Link href="/">
              <Button variant="outline">{copy("Back to dashboard")}</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (post.status !== "published") {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <div className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-12">
          <div className="text-center space-y-4">
            <h1 className="text-2xl font-semibold">{copy("Cannot duplicate this post")}</h1>
            <p className="text-muted-foreground text-sm">{copy("Only published posts can be duplicated.")}</p>
            <Link href={`/posts/${id}`}>
              <Button variant="outline">{copy("Back to post")}</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-6">
        <div className="mb-6 space-y-3 animate-reveal">
          <BackLink href={`/posts/${id}`} label={copy("Back to post")} />
          <div className="flex items-center gap-3">
            <div className="section-kicker !mb-0">
              <span className="section-kicker-dot" />
              <span className="section-kicker-label">
                {hasFeature("BIGBANG") ? copy("Recycle") : copy("Duplicate")}
              </span>
            </div>
            <span className="h-3 w-px bg-border" />
            <h1 className="text-xl font-semibold tracking-[-0.025em] text-foreground">
              <UiCopy
                source="Create a <part1>new post</part1>"
                components={{ part1: <span className="text-primary" /> }}
              />
            </h1>
          </div>
        </div>
        <PostForm mode="duplicate" existingPost={post} />
      </main>
    </div>
  );
}
