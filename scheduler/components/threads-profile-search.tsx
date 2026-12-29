"use client";
import { useState } from "react";

import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

type Profile = { username: string; name?: string; biography?: string; follower_count?: number };
type Post = { postId: string; text?: string; permalink: string };
function safeLink(link: string) {
  try {
    const url = new URL(link);
    return url.protocol === "https:" && /^(www\.)?threads\.(com|net)$/u.test(url.hostname) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
export function ThreadsProfileSearch({
  url,
  accountId,
  viewerId,
}: {
  url: string;
  accountId: string;
  viewerId?: string;
}) {
  const { copy, locale } = useUiCopy();
  const [value, setValue] = useState("");
  const [username, submit] = useState("");
  const query = useQuery({
    enabled: !!username,
    queryKey: ["threads-profile", url, viewerId, accountId, username],
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      async function lookup<T>(action: string): Promise<T> {
        const target = new URL(url, window.location.origin);
        for (const [k, v] of Object.entries({ accountId, username, action })) target.searchParams.set(k, v);
        const response = await fetch(target, { cache: "no-store", signal });
        const json = await response.json();
        if (!response.ok)
          throw new Error(typeof json.error === "string" ? json.error : copy("Check the connection and permissions."));
        return json;
      }
      const { profile } = await lookup<{ profile: Profile }>("profile");
      const { posts } = await lookup<{ posts: Post[] }>("posts");
      return { profile, posts };
    },
  });
  const profile = query.data?.profile;
  const handle = value.trim().replace(/^@/u, "").toLowerCase();
  return (
    <details className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-medium">{copy("Public Threads profile")}</summary>
      <form
        className="mt-3 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (username === handle) void query.refetch();
          else submit(handle);
        }}>
        <Input
          className="min-w-32 flex-1"
          aria-label={copy("Username")}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="@threads"
          maxLength={31}
        />
        <Button size="sm" disabled={query.isFetching || !handle}>
          {query.isFetching ? copy("Loading…") : copy("Search")}
        </Button>
      </form>
      {query.error && (
        <p role="alert" className="mt-2 text-destructive">
          {query.error.message}
        </p>
      )}
      {profile && (
        <div className="mt-3 space-y-2" aria-live="polite">
          <div>
            <strong>{profile.name}</strong> <bdi>@{profile.username}</bdi>
            {profile.follower_count != null && (
              <>
                {" "}
                · {copy("Followers")} {profile.follower_count.toLocaleString(locale)}
              </>
            )}
          </div>
          <p className="wrap-anywhere text-muted-foreground">{profile.biography}</p>
          {query.data?.posts.length === 0 && <p>{copy("No posts yet.")}</p>}
          {query.data?.posts.slice(0, 5).map((post) => (
            <div key={post.postId} className="border-t pt-2">
              <p className="line-clamp-3 wrap-anywhere">{post.text}</p>
              {safeLink(post.permalink) && (
                <a target="_blank" rel="noreferrer" className="text-xs underline" href={safeLink(post.permalink)}>
                  {copy("Open original")}
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </details>
  );
}
