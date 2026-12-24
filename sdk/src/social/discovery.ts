import { z } from "zod";
export interface SearchAccount {
  platform: string;
  platformAccountId: string;
  accessToken: string;
  tokenMetadata?: unknown;
}
export class DiscoveryError extends Error {}
export type SocialSearchMatch = {
  nativeId: string;
  url: string;
  body: string;
  author: string;
  publishedAt: string;
  target?: Record<string, string>;
};
const text = z
  .string()
  .nullish()
  .transform((v) => v ?? "");
const media = z.object({ id: z.string(), text, caption: text, username: text, permalink: text, timestamp: text });
const video = z.object({
  id: z.object({ videoId: z.string() }),
  snippet: z.object({ title: text, channelTitle: text, publishedAt: text }),
});
const ref = z.object({ uri: z.string(), cid: z.string() });
const blue = ref.extend({
  author: z.object({ handle: z.string() }),
  record: z.object({ text, createdAt: text, reply: z.object({ root: ref }).optional() }),
});

export function queryFor(platform: string, input: string) {
  const term = input.trim();
  if (!term || term.length > 120 || /[\r\n]/u.test(term))
    throw new DiscoveryError("Use a search term of up to 120 characters.");
  if (platform === "instagram" || platform === "forem") {
    const tag = term.replace(/^#/u, "").toLowerCase();
    if (!/^[\p{L}\p{N}_]+$/u.test(tag)) throw new DiscoveryError("Enter one hashtag without spaces.");
    return tag;
  }
  return term;
}
async function get(endpoint: string, params: Record<string, string>, token?: string) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    headers: token ? { Authorization: "Bearer " + token } : {},
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) throw new DiscoveryError("Search failed. Check account permissions and provider limits.");
  return response.json() as Promise<unknown>;
}
export async function searchSocialPosts(
  account: SearchAccount,
  input: string,
  top = false,
): Promise<SocialSearchMatch[]> {
  const { platform, platformAccountId: user, accessToken: token } = account;
  const q = queryFor(platform, input);
  switch (platform) {
    case "threads":
    case "instagram": {
      let data: unknown;
      if (platform === "instagram") {
        if ((account.tokenMetadata as { instagramLogin?: string } | undefined)?.instagramLogin !== "facebook")
          throw new DiscoveryError("Connect Instagram through a Facebook Page for hashtag search.");
        const base = "https://graph.facebook.com/v25.0/";
        const tags = z
          .object({ data: z.array(z.object({ id: z.string().regex(/^\d+$/u) })) })
          .parse(await get(base + "ig_hashtag_search", { user_id: user, q }, token));
        if (tags.data.length === 0) return [];
        data = await get(
          base + tags.data[0].id + (top ? "/top_media" : "/recent_media"),
          { user_id: user, fields: "id,caption,permalink,timestamp", limit: "20" },
          token,
        );
      } else
        data = await get(
          "https://graph.threads.net/v1.0/keyword_search",
          { q, search_type: top ? "TOP" : "RECENT", fields: "id,text,username,permalink,timestamp", limit: "20" },
          token,
        );
      return z
        .object({ data: z.array(media) })
        .parse(data)
        .data.map((m) => ({
          nativeId: m.id,
          url: m.permalink,
          body: m.text || m.caption,
          author: m.username,
          publishedAt: m.timestamp,
        }));
    }
    case "bluesky": {
      const data = z.object({ posts: z.array(blue) }).parse(
        await get("https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts", {
          q,
          sort: top ? "top" : "latest",
          limit: "20",
        }),
      );
      return data.posts.map((p) => ({
        nativeId: p.uri,
        body: p.record.text,
        url:
          "https://bsky.app/profile/" +
          encodeURIComponent(p.author.handle) +
          "/post/" +
          encodeURIComponent(p.uri.split("/").at(-1) ?? ""),
        author: p.author.handle,
        publishedAt: p.record.createdAt,
        target: {
          rootUri: p.record.reply?.root.uri ?? p.uri,
          rootCid: p.record.reply?.root.cid ?? p.cid,
          parentUri: p.uri,
          parentCid: p.cid,
        },
      }));
    }
    case "youtube": {
      const data = z
        .object({ items: z.array(video) })
        .parse(
          await get(
            "https://www.googleapis.com/youtube/v3/search",
            { q, part: "snippet", type: "video", order: top ? "relevance" : "date", maxResults: "10" },
            token,
          ),
        );
      return data.items.map((v) => ({
        nativeId: v.id.videoId,
        url: "https://www.youtube.com/watch?v=" + encodeURIComponent(v.id.videoId),
        body: v.snippet.title,
        author: v.snippet.channelTitle,
        publishedAt: v.snippet.publishedAt,
      }));
    }
    case "forem": {
      const rows = z
        .array(
          z.object({
            id: z.number(),
            url: z.string(),
            title: text,
            published_at: text,
            user: z.object({ username: text }),
          }),
        )
        .parse(await get("https://dev.to/api/articles", { tag: q, per_page: "20" }));
      return rows.map((a) => ({
        nativeId: String(a.id),
        url: a.url,
        body: a.title,
        author: a.user.username,
        publishedAt: a.published_at,
      }));
    }
    case "twitter":
    case "x": {
      const rows = z
        .object({ data: z.array(z.object({ id: z.string(), text, author_id: text, created_at: text })).optional() })
        .parse(
          await get(
            "https://api.x.com/2/tweets/search/recent",
            { query: q, "tweet.fields": "created_at,author_id", max_results: "10" },
            token,
          ),
        );
      return (rows.data ?? []).map((a) => ({
        nativeId: a.id,
        url: "https://x.com/i/status/" + encodeURIComponent(a.id),
        body: a.text,
        author: a.author_id,
        publishedAt: a.created_at,
      }));
    }
    default: {
      throw new DiscoveryError("Unsupported search platform.");
    }
  }
}
