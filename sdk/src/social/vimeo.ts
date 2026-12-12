import { z } from "zod";

import {
  bearer,
  invalidRequest,
  invalidResponse,
  number,
  page,
  pageLimit,
  record,
  requestJson,
  safeCursor,
  string,
  uncertainReply,
} from "./shared";

import { VIMEO_ACCEPT, VIMEO_ID } from "../publishers/vimeo/client";

import type {
  SocialActivityAccount,
  SocialActivityCapability,
  SocialActivityPage,
  SocialActivityPostTarget,
  SocialActivityProvider,
  SocialActivityResult,
  SocialComment,
  SocialReply,
  SocialReplyRequest,
} from "../types/social";

// Each page makes exactly one request so Inbox can enforce its sync budget.
// Save bounded numeric IDs, never the provider's paging links.
const cursorSchema = z.object({
  video: z.string().regex(VIMEO_ID),
  next: z.number().int().min(0).max(1_000_000),
  replies: z.number().int().positive().max(1_000_000),
  parents: z.array(z.string().regex(VIMEO_ID)).max(50),
});

function cursorFor(video: string, cursor?: string) {
  if (cursor === undefined) return { video, next: 1, replies: 1, parents: [] as string[] };
  const value = safeCursor(cursor);
  if (!value) return;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(value));
    if (parsed.success && parsed.data.video === video && (parsed.data.next || parsed.data.parents.length > 0))
      return parsed.data;
  } catch {
    return;
  }
}

function commentId(uri: unknown, video: string, parent?: string) {
  const match = /^\/videos\/(\d+)\/comments\/(\d+)(?:\/replies\/(\d+))?$/u.exec(string(uri) ?? "");
  if (!match || match[1] !== video || (match[3] && match[2] !== parent)) return;
  const id = match[3] ?? match[2];
  return id !== parent && VIMEO_ID.test(id) ? id : undefined;
}

export class VimeoProvider implements SocialActivityProvider {
  readonly platform = "vimeo";

  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies"]);
  }

  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const video = post.nativePostId;
    const cursor = cursorFor(video, options.cursor);
    if (!cursor || !VIMEO_ID.test(video)) return invalidRequest("Vimeo", "invalid video ID or cursor.");
    const parent = cursor.parents[0];
    const url = new URL(`https://api.vimeo.com/videos/${video}/comments${parent ? `/${parent}/replies` : ""}`);
    url.searchParams.set("page", String(parent ? cursor.replies : cursor.next));
    const limit = Math.min(50, pageLimit(options.limit));
    url.searchParams.set("per_page", String(limit));
    if (!parent) url.searchParams.set("direction", "desc");
    const { result } = await requestJson("Vimeo", url, {
      headers: { ...bearer(account.accessToken), Accept: VIMEO_ACCEPT },
    });
    if (!result.ok) return result;
    const { data, paging } = result.data;
    if (!Array.isArray(data) || data.length > limit) return invalidResponse("Vimeo");
    const comments: SocialComment[] = [];
    for (const row of data) {
      const item = record(row);
      const nativeId = commentId(item.uri, video, parent);
      if (!nativeId || typeof item.text !== "string") return invalidResponse("Vimeo");
      const user = record(item.user);
      const replies = record(record(record(item.metadata).connections).replies);
      const replyCount = number(replies.total);
      if (!parent && replyCount && replyCount > 0) cursor.parents.push(nativeId);
      comments.push({
        nativeId,
        nativePostId: video,
        parentNativeId: parent,
        kind: parent ? "reply" : "comment",
        author: { id: /^\/users\/(\d+)$/u.exec(string(user.uri) ?? "")?.[1], name: string(user.name) },
        body: item.text,
        createdAt: string(item.created_on),
        replyCount,
        canReply: !Array.isArray(replies.options) || replies.options.includes("POST"),
        replyTarget: { parent: parent ?? nativeId },
      });
    }
    const more = Boolean(string(record(paging).next));
    if (!parent) cursor.next = more ? cursor.next + 1 : 0;
    else if (more) cursor.replies++;
    else {
      cursor.parents.shift();
      cursor.replies = 1;
    }
    return {
      ok: true,
      data: page(comments, cursor.next || cursor.parents.length > 0 ? JSON.stringify(cursor) : undefined),
    };
  }

  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    const video = target.nativePostId;
    const parent = string(target.replyTarget?.parent) ?? target.parentNativeId ?? target.nativeId;
    if (!target.canReply || !VIMEO_ID.test(video) || !VIMEO_ID.test(parent) || !text.trim())
      return invalidRequest("Vimeo", "choose a comment open for replies and enter a message.");
    const { result } = await requestJson(
      "Vimeo",
      new URL(`https://api.vimeo.com/videos/${video}/comments/${parent}/replies`),
      {
        headers: { ...bearer(account.accessToken), Accept: VIMEO_ACCEPT, "Content-Type": "application/json" },
        method: "POST",
        body: JSON.stringify({ text: text.trim() }),
      },
    );
    if (!result.ok) return result;
    const nativeId = commentId(result.data.uri, video, parent);
    if (!nativeId) return uncertainReply("Vimeo");
    return { ok: true, data: { nativeId, createdAt: string(result.data.created_on) ?? new Date().toISOString() } };
  }
}
