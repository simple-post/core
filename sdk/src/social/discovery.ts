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
async function get(endpoint: string, params: Record<string, string>, token?: string, lookup?: { timeoutMs: number }) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    headers: token ? { Authorization: "Bearer " + token } : {},
    signal: AbortSignal.timeout(lookup?.timeoutMs ?? 10_000),
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok && lookup) {
    const body = await response.json().catch(() => null);
    const code = body?.error?.code;
    if (response.status === 429 || [4, 17, 32, 613].includes(code)) throw new ThreadsProviderError("rate_limited");
    if (response.status === 401 || code === 190) throw new ThreadsProviderError("reconnect_required");
    if (response.status === 403 || [10, 200].includes(code)) throw new ThreadsProviderError("provider_restricted");
    throw new ThreadsProviderError("provider_error");
  }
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

const threadsHandle = z.string().regex(/^[a-zA-Z0-9._]{1,30}$/u);
const publicProfile = z.object({
  username: threadsHandle,
  name: text,
  biography: text,
  profile_picture_url: text,
  is_verified: z.boolean().optional(),
  follower_count: z.number().optional(),
});
const publicPosts = z.object({
  data: z.array(
    z.object({
      id: z.string().regex(/^[1-9]\d*$/u),
      username: threadsHandle,
      permalink: z.string(),
      text,
      timestamp: text,
    }),
  ),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: z.string().optional() }).optional(),
    })
    .optional(),
});

// A shortcode identifies a link, but is not a Graph media ID. Only return IDs supplied by Meta.
function threadsLink(value: string) {
  const match =
    /^https:\/\/(?:www\.)?threads\.(?:net|com)\/(?:@([a-z0-9._]{1,30})\/post|t)\/([a-z0-9_-]{1,64})\/?(?:[?#].*)?$/iu.exec(
      value,
    );
  if (!match) return;
  return { username: match[1]?.toLowerCase(), code: match[2] };
}

export const THREADS_DEFAULT_PAGES = 10;
export const THREADS_MAX_PAGES = 20;
const THREADS_PAGE_SIZE = 50;
const LOOKUP_BUDGET_MS = 20_000;

export type ThreadsLookup = {
  action: "profile" | "posts" | "resolve";
  username?: string;
  permalink?: string;
  after?: string;
  maxPages?: number;
};

type ProviderFailure =
  | "rate_limited"
  | "reconnect_required"
  | "provider_restricted"
  | "provider_error"
  | "timeout"
  | "invalid_response";
export class ThreadsProviderError extends DiscoveryError {
  constructor(readonly reason: ProviderFailure) {
    super("Threads lookup failed: " + reason);
  }
}

export function threadsLookupTarget(input: ThreadsLookup) {
  const link = input.action === "resolve" ? threadsLink(input.permalink ?? "") : undefined;
  if (input.action === "resolve" && !link) throw new DiscoveryError("Use a Threads post permalink.");
  const handle = input.username?.replace(/^@/u, "").toLowerCase();
  const username = link?.username ?? handle;
  if (!username || !threadsHandle.safeParse(username).success || (handle && handle !== username))
    throw new DiscoveryError("Supply the exact Threads username. For a short link, include its author.");
  return { username, code: link?.code };
}

// A stored URL must prove the author itself or be paired with the provider's username.
export function matchesThreadsLink(target: { username: string; code?: string }, permalink: string, author?: string) {
  const candidate = threadsLink(permalink);
  const handle = author?.replace(/^@/u, "").toLowerCase();
  return Boolean(
    candidate &&
    candidate.code === target.code &&
    (candidate.username || handle) === target.username &&
    (!handle || handle === target.username),
  );
}

export async function lookupThreads(token: string, input: ThreadsLookup) {
  const target = threadsLookupTarget(input);
  const { username } = target;
  const maxPages = input.maxPages ?? THREADS_DEFAULT_PAGES;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > THREADS_MAX_PAGES)
    throw new DiscoveryError("Invalid Threads page limit.");
  const base = "https://graph.threads.com/v1.0/";
  const deadline = Date.now() + LOOKUP_BUDGET_MS;
  let after = input.after;
  let requests = 0;
  let postsChecked = 0;
  const seen = new Set<string>();
  const progress = () => ({ requests, postsChecked });
  try {
    if (input.action === "profile") {
      requests++;
      const profile = publicProfile.parse(
        await get(base + "profile_lookup", { username }, token, { timeoutMs: 10_000 }),
      );
      if (profile.username.toLowerCase() !== username) throw new ThreadsProviderError("invalid_response");
      return { profile, ...progress() };
    }
    // Never follow paging URLs, which may contain the access token.
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new ThreadsProviderError("timeout");
      if (after) seen.add(after);
      requests++;
      const result = publicPosts.parse(
        await get(
          base + "profile_posts",
          {
            username,
            fields: "id,username,permalink,text,timestamp",
            limit: String(THREADS_PAGE_SIZE),
            ...(after ? { after } : {}),
          },
          token,
          { timeoutMs: Math.min(remaining, 10_000) },
        ),
      );
      const posts = result.data.map(({ id, ...post }) => ({ ...post, postId: id }));
      postsChecked += posts.length;
      const cursor = result.paging?.cursors?.after;
      const next = result.paging?.next && cursor && !seen.has(cursor) && cursor.length <= 2048 ? cursor : null;
      if (input.action === "posts") return { posts, after: next, ...progress() };
      const found = posts.find((post) => matchesThreadsLink(target, post.permalink, post.username));
      if (found) return { found: true as const, source: "profile_posts" as const, ...found, ...progress() };
      if (!next)
        return {
          found: false as const,
          reason: result.paging?.next ? "invalid_cursor" : "not_found",
          after: null,
          ...progress(),
        };
      after = next;
      if (requests >= maxPages) return { found: false as const, reason: "page_limit", after, ...progress() };
    }
  } catch (error) {
    const failure = threadsFailure(error);
    if (input.action !== "resolve") throw failure;
    return { found: false as const, reason: failure.reason, after: after ?? null, ...progress() };
  }
}

function threadsFailure(error: unknown) {
  if (error instanceof ThreadsProviderError) return error;
  if (error instanceof z.ZodError || error instanceof SyntaxError) return new ThreadsProviderError("invalid_response");
  if (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  )
    return new ThreadsProviderError("timeout");
  return new ThreadsProviderError("provider_error");
}
