import { readSite, requestWordPress, safeUrl, wordPressId, WordPressError, type WordPressCredentials } from "./api";

import { pickMetrics, postAnalyticsResult, toFiniteNumber } from "../../utils/analytics";

import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";

interface Counters {
  views?: number;
  discussion?: { comment_count?: number };
  like_count?: number;
}

export async function fetchWordPressPostAnalytics(
  credentials: WordPressCredentials,
  target: AnalyticsTarget,
  signal?: AbortSignal,
): Promise<PostAnalytics> {
  const id = wordPressId(target.postId);
  if (!id) return postAnalyticsResult("wordpress", target.postId, "not_found");
  let stats: Counters;
  try {
    stats = await requestWordPress<Counters>(credentials, `/stats/post/${id}?fields=views,like_count,discussion`, {
      signal,
    });
  } catch (error) {
    // Authors may be able to publish and read interaction counts without Stats access.
    if (!(error instanceof WordPressError && [403, 404].includes(error.response.status))) throw error;
    stats = {};
  }
  let url: string | undefined;
  let publishedAt: string | undefined;
  if (stats.like_count == null || stats.discussion?.comment_count == null) {
    const post = await requestWordPress<Counters & { ID?: number; URL?: string; date?: string }>(
      credentials,
      `/posts/${id}?fields=ID,URL,date,like_count,discussion`,
      { signal },
    );
    if (wordPressId(post.ID) !== id) throw new Error("WordPress.com returned an unexpected post.");
    url = safeUrl(post.URL);
    publishedAt = post.date;
    stats = {
      ...stats,
      like_count: post.like_count ?? stats.like_count,
      discussion: post.discussion ?? stats.discussion,
    };
  }
  const metrics = pickMetrics(
    { views: stats.views, like_count: stats.like_count, comment_count: stats.discussion?.comment_count },
    { views: "views", like_count: "likes", comment_count: "comments" },
  );
  if (Object.keys(metrics).length === 0) throw new Error("WordPress.com returned no post metrics.");
  return postAnalyticsResult("wordpress", id, "ok", { metrics, url, publishedAt });
}

export async function fetchWordPressAccountAnalytics(
  credentials: WordPressCredentials,
  signal?: AbortSignal,
): Promise<AccountAnalytics> {
  const site = await readSite(credentials, signal);
  const followers = toFiniteNumber(site.subscribers_count);
  const posts = toFiniteNumber(site.post_count);
  if (followers === undefined && posts === undefined) throw new Error("WordPress.com returned no site metrics.");
  return {
    platform: "wordpress",
    status: "ok",
    metrics: { ...(followers !== undefined && { followers }), ...(posts !== undefined && { posts }) },
    fetchedAt: new Date().toISOString(),
  };
}
