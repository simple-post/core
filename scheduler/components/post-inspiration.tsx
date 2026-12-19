"use client";

import Link from "next/link";

import { useQuery } from "@tanstack/react-query";
import { Repeat2, Shuffle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useFeatures } from "@/hooks/use-features";
import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

interface Suggestion {
  id: string;
  message: string;
  publishedAt: string;
  thumbnail: string | null;
}

export function PostInspiration({ workspace }: { workspace?: string }) {
  const { copy, locale } = useUiCopy();
  const enabled = useFeatures().hasFeature("BIGBANG");
  const { data: session } = useSession();
  const { data, isFetching, refetch } = useQuery({
    queryKey: ["inspiration", session?.user.id, workspace],
    enabled,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    queryFn: async (): Promise<Suggestion[]> => {
      const response = await fetch(workspaceHref("/api/dashboard/inspiration", workspace), { cache: "no-store" });
      if (!response.ok) throw new Error("Inspiration unavailable");
      const result = await response.json();
      return result.posts;
    },
  });
  if (!enabled || !data?.length) return null;
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">{copy("Repost inspiration")}</h2>
        <Button type="button" size="sm" variant="ghost" disabled={isFetching} onClick={() => void refetch()}>
          <Shuffle className="size-4" />
          {copy("Shuffle")}
        </Button>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {data.map((post) => (
          <article key={post.id} className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border bg-card p-4">
            <Link
              href={workspaceHref(`/posts/${post.id}`, workspace)}
              className="flex items-start gap-3 text-sm cursor-pointer hover:no-underline">
              {post.thumbnail && (
                <img src={post.thumbnail} className="size-12 shrink-0 rounded-md object-cover" alt="" loading="lazy" />
              )}
              <span dir="auto" className="line-clamp-3 break-words">
                {post.message || copy("(No text)")}
              </span>
            </Link>
            <div className="flex items-center justify-between">
              <time className="text-xs text-muted-foreground" dateTime={post.publishedAt}>
                {new Date(post.publishedAt).toLocaleDateString(locale, { dateStyle: "medium" })}
              </time>
              <Button size="sm" variant="outline" asChild>
                <Link href={workspaceHref(`/posts/${post.id}/duplicate`, workspace)}>
                  <Repeat2 className="size-4" />
                  {copy("Recycle")}
                </Link>
              </Button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
