import axios from "axios";

import { foremSafeLookup, normalizeForemInstanceUrl } from "./publishers/forem/security";

import type { SocialActivityAccount } from "./types/social";

export interface NativePost {
  id: string;
  body: string;
  publishedAt: string;
  editedAt?: string;
  url?: string;
  platformData?: Record<string, string>;
  metrics?: Partial<Record<"views" | "likes" | "comments" | "shares" | "quotes" | "saves", number>>;
}
export interface NativePostPage {
  posts: NativePost[];
  cursor?: string;
  fetched: number;
}
/** X rejected the timeline request before returning any resources. */
export class NativePostRequestRejectedError extends Error {
  constructor(public readonly status: number) {
    super("X rejected the post history request.");
  }
}

type Entry = Record<string, unknown>;
function obj(value: unknown): Entry {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Entry) : {};
}
function str(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}
function post(id: unknown, body: unknown, date: unknown, url?: unknown): NativePost {
  const time = typeof date === "number" ? date : Date.parse(str(date));
  return {
    id: str(id),
    body: str(body),
    publishedAt: Number.isFinite(time) ? new Date(time).toISOString() : "",
    url: str(url).startsWith("https://") ? str(url) : undefined,
  };
}

/** Fetch one provider page. Cursors are opaque values, never request URLs. */
export async function listNativePosts(
  account: SocialActivityAccount,
  since: Date,
  limit: number,
  cursor?: string,
  until: Date = new Date(),
): Promise<NativePostPage> {
  const token = account.accessToken;
  const platform = account.platform;
  const id = encodeURIComponent(account.platformAccountId);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (!Number.isSafeInteger(limit) || limit < 5 || limit > 100)
    throw new Error("Post history page size must be between 5 and 100.");
  const pageSize = limit;
  const read = async (url: string, params: Record<string, unknown>) => {
    try {
      const response = await axios.get<unknown>(url, {
        headers,
        params,
        maxRedirects: 0,
        timeout: 12_000,
        maxContentLength: 4 * 1024 * 1024,
        ...(platform === "forem" && { lookup: foremSafeLookup }),
      });
      return response.data;
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if ((platform === "x" || platform === "twitter") && status && [400, 401, 403, 404, 429].includes(status))
        throw new NativePostRequestRejectedError(status);
      throw error;
    }
  };
  function page(
    rows: unknown,
    map: (entry: Entry) => NativePost,
    next?: unknown,
    chronological = true,
  ): NativePostPage {
    if (!Array.isArray(rows)) throw new Error("Provider returned an invalid post list.");
    const parsed = rows.map((row) => map(obj(row)));
    const cutoff = since.toISOString();
    return {
      posts: parsed.filter(
        (p) => p.id && p.publishedAt && p.publishedAt >= cutoff && p.publishedAt <= until.toISOString(),
      ),
      fetched: rows.length,
      cursor:
        chronological && parsed.length > 0 && parsed.every((p) => p.publishedAt && p.publishedAt < cutoff)
          ? undefined
          : str(next) || undefined,
    };
  }
  switch (platform) {
    case "twitter":
    case "x": {
      const data = obj(
        await read(`https://api.x.com/2/users/${id}/tweets`, {
          max_results: pageSize,
          start_time: since.toISOString(),
          end_time: until.toISOString(),
          pagination_token: cursor,
          exclude: "retweets",
          "tweet.fields": "created_at,note_tweet,public_metrics",
        }),
      );
      if (!Array.isArray(data.data) && (data.errors || data.data != null || !data.meta))
        throw new NativePostRequestRejectedError(200);
      if (Array.isArray(data.data) && !data.meta && data.data.length === 0)
        throw new NativePostRequestRejectedError(200);
      return page(
        data.data ?? [],
        (r) => {
          const result = post(r.id, obj(r.note_tweet).text ?? r.text, r.created_at, `https://x.com/i/status/${r.id}`);
          const metrics = obj(r.public_metrics);
          const names = {
            views: "impression_count",
            likes: "like_count",
            comments: "reply_count",
            shares: "retweet_count",
            quotes: "quote_count",
            saves: "bookmark_count",
          } as const;
          for (const [name, field] of Object.entries(names)) {
            const value = metrics[field];
            if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
              result.metrics = { ...result.metrics, [name]: Math.min(value, 2_147_483_647) };
          }
          return result;
        },
        obj(data.meta).next_token,
      );
    }
    case "instagram":
    case "facebook":
    case "threads": {
      const instagramGraph =
        account.credentials?.graphApi === "facebook"
          ? "https://graph.facebook.com/v25.0"
          : "https://graph.instagram.com/v25.0";
      const { graph, edge, fields } = {
        instagram: { graph: instagramGraph, edge: "media", fields: "id,caption,timestamp,permalink" },
        facebook: {
          graph: "https://graph.facebook.com/v25.0",
          edge: "published_posts",
          fields: "id,message,created_time,permalink_url,attachments{target,type}",
        },
        threads: { graph: "https://graph.threads.net/v1.0", edge: "threads", fields: "id,text,timestamp,permalink" },
      }[platform];
      const data = obj(
        await read(`${graph}/${id}/${edge}`, {
          fields,
          after: cursor,
          limit: Math.min(50, pageSize),
          ...(platform !== "instagram" && { since: Math.floor(since.getTime() / 1000) }),
        }),
      );
      const paging = obj(data.paging);
      return page(
        data.data,
        (r) => {
          const item = post(
            r.id,
            r.message ?? r.caption ?? r.text,
            r.timestamp ?? r.created_time,
            r.permalink ?? r.permalink_url,
          );
          const attachments = obj(r.attachments).data;
          if (platform === "facebook" && Array.isArray(attachments) && attachments.length === 1) {
            const attachment = obj(attachments[0]);
            const videoId = str(obj(attachment.target).id);
            if (videoId && str(attachment.type).startsWith("video")) item.platformData = { videoId };
          }
          return item;
        },
        paging.next && obj(paging.cursors).after,
      );
    }
    case "bluesky": {
      delete headers.Authorization;
      const data = obj(
        await read("https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed", {
          actor: account.platformAccountId,
          limit: pageSize,
          cursor,
        }),
      );
      const result = page(
        data.feed,
        (r) => {
          const item = obj(r.post),
            record = obj(item.record),
            author = obj(item.author);
          const p = post(
            author.did === account.platformAccountId && !r.reason ? item.uri : undefined,
            record.text,
            record.createdAt,
            `https://bsky.app/profile/${encodeURIComponent(str(author.handle))}/post/${str(item.uri).split("/").at(-1)}`,
          );
          p.platformData = { uri: str(item.uri), cid: str(item.cid) };
          return p;
        },
        data.cursor,
        false,
      );
      // Reposts may reference older originals; use feed event time to end the traversal.
      if (
        Array.isArray(data.feed) &&
        data.feed.length > 0 &&
        data.feed.every(
          (item) => str(obj(obj(item).reason).indexedAt ?? obj(obj(item).post).indexedAt) < since.toISOString(),
        )
      )
        result.cursor = undefined;
      return result;
    }
    case "pinterest": {
      const data = obj(
        await read("https://api.pinterest.com/v5/pins", {
          page_size: pageSize,
          bookmark: cursor,
          pin_filter: "exclude_repins",
        }),
      );
      return page(
        data.items,
        (r) => post(r.id, r.description || r.title, r.created_at, `https://www.pinterest.com/pin/${r.id}/`),
        data.bookmark,
      );
    }
    case "forem": {
      const base = normalizeForemInstanceUrl(str(account.credentials?.instanceUrl) || "https://dev.to");
      delete headers.Authorization;
      headers["api-key"] = token;
      headers.Accept = "application/vnd.forem.api-v1+json";
      const n = Number(cursor || 1);
      const rows = await read(`${base}/api/articles/me/published`, { page: n, per_page: pageSize });
      return page(
        rows,
        (r) => post(r.id, r.title, r.published_at, r.url),
        Array.isArray(rows) && rows.length === pageSize ? n + 1 : undefined,
      );
    }
    case "linkedin": {
      headers["Linkedin-Version"] = "202606";
      headers["X-RestLi-Method"] = "FINDER";
      headers["X-Restli-Protocol-Version"] = "2.0.0";
      const author = account.platformAccountId.startsWith("urn:li:")
        ? account.platformAccountId
        : `urn:li:person:${account.platformAccountId}`;
      const start = Number(cursor || 0);
      const data = obj(
        await read(`https://api.linkedin.com/rest/posts?author=${encodeURIComponent(author)}`, {
          q: "author",
          start,
          count: pageSize,
          sortBy: "CREATED",
        }),
      );
      const rows = data.elements;
      const links = obj(data.paging).links;
      const link = Array.isArray(links)
        ? links.map((link) => obj(link)).find((link) => link.rel === "next")
        : undefined;
      const next = link?.href
        ? new URL(str(link.href), "https://api.linkedin.com").searchParams.get("start")
        : undefined;
      return page(
        rows,
        (r) =>
          post(
            r.lifecycleState === "PUBLISHED" ? r.id : undefined,
            r.commentary,
            r.publishedAt ?? r.createdAt,
            `https://www.linkedin.com/feed/update/${r.id}/`,
          ),
        next && Number(next) > start ? next : undefined,
      );
    }
    case "tiktok": {
      const response = await axios.post(
        "https://open.tiktokapis.com/v2/video/list/?fields=id,create_time,title,video_description,share_url",
        { max_count: Math.min(20, pageSize), ...(cursor && { cursor: Number(cursor) }) },
        { headers, timeout: 12_000, maxRedirects: 0 },
      );
      if (response.data.error?.code !== "ok") throw new Error("TikTok video listing requires video.list access.");
      const data = obj(response.data.data);
      return page(
        data.videos,
        (r) => post(r.id, r.video_description || r.title, Number(r.create_time) * 1000, r.share_url),
        data.has_more ? data.cursor : undefined,
      );
    }
    case "youtube": {
      const saved = cursor ? obj(JSON.parse(cursor)) : {};
      let playlistId = str(saved.playlistId);
      if (!playlistId) {
        const channel = obj(
          await read("https://www.googleapis.com/youtube/v3/channels", {
            part: "contentDetails",
            id: account.platformAccountId,
          }),
        );
        const item = Array.isArray(channel.items) ? obj(channel.items[0]) : {};
        playlistId = str(obj(obj(item.contentDetails).relatedPlaylists).uploads);
        if (!playlistId) throw new Error("YouTube did not return this channel's uploads playlist.");
      }
      const data = obj(
        await read("https://www.googleapis.com/youtube/v3/playlistItems", {
          part: "snippet,contentDetails,status",
          playlistId,
          pageToken: saved.pageToken,
          maxResults: Math.min(50, pageSize),
        }),
      );
      return page(
        data.items,
        (r) => {
          const s = obj(r.snippet),
            d = obj(r.contentDetails);
          return post(
            obj(r.status).privacyStatus === "public" || obj(r.status).privacyStatus === "unlisted"
              ? d.videoId
              : undefined,
            s.title,
            d.videoPublishedAt,
            `https://www.youtube.com/watch?v=${d.videoId}`,
          );
        },
        data.nextPageToken ? JSON.stringify({ playlistId, pageToken: data.nextPageToken }) : undefined,
      );
    }
    default: {
      throw new Error("This connection does not provide historical posts.");
    }
  }
}
