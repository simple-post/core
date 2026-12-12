import {
  failure,
  invalidRequest,
  invalidResponse,
  number,
  page,
  pageLimit,
  record,
  safeCursor,
  string,
  trimmedReply,
  uncertainReply,
  uncertainWrite,
  type JsonRecord,
} from "./shared";

import {
  id,
  LemmyError,
  lemmyRequest,
  parseId,
  verifyLemmyConnection,
  type LemmySession,
} from "../publishers/lemmy/client";

import type {
  SocialActivityAccount,
  SocialActivityCapability,
  SocialActivityErrorCode,
  SocialActivityPage,
  SocialActivityPostTarget,
  SocialActivityProvider,
  SocialActivityResult,
  SocialComment,
  SocialLike,
  SocialLikeRequest,
  SocialReply,
  SocialReplyRequest,
} from "../types/social";

async function sessionFor(account: SocialActivityAccount): Promise<LemmySession> {
  const { instanceUrl, community, communityId, personId, apiVersion } = record(account.credentials);
  if (
    typeof instanceUrl !== "string" ||
    typeof community !== "string" ||
    (personId !== undefined && !id(personId)) ||
    (communityId !== undefined && !id(communityId))
  )
    throw new LemmyError(401);
  const { metadata } = await verifyLemmyConnection({
    instanceUrl,
    community,
    accessToken: account.accessToken,
    ...(id(personId) && { personId }),
    ...(id(communityId) && { communityId }),
    ...(apiVersion === "v4" && { apiVersion }),
  });
  return { ...metadata, accessToken: account.accessToken };
}

function rejected<T>(error: unknown, write = false): SocialActivityResult<T> {
  const codes: Record<number, SocialActivityErrorCode> = {
    400: "invalid_request",
    401: "authentication",
    403: "permission_required",
    404: "not_found",
    422: "invalid_request",
    429: "rate_limited",
  };
  const status = error instanceof LemmyError ? error.response.status : 0;
  if (write && !codes[status]) return uncertainWrite("Lemmy");
  return failure(
    "Lemmy",
    codes[status] ?? "transient",
    error instanceof LemmyError ? error.message : "Could not contact Lemmy.",
  );
}

// A comment, post and user can all have the same number on the home instance.
function parseComment(session: LemmySession, row: JsonRecord, postId: number): SocialComment | undefined {
  const c = record(row.comment);
  const p = record(row.post);
  if (
    !id(c.id) ||
    c.post_id !== postId ||
    c.removed ||
    c.deleted ||
    p.id !== postId ||
    p.creator_id !== session.personId ||
    p.community_id !== session.communityId ||
    p.removed ||
    p.deleted
  )
    return;
  const path = string(c.path)?.split(".");
  const parent = parseId(path?.at(-2));
  const counts = session.apiVersion === "v3" ? record(row.counts) : c;
  const author = record(row.creator);
  const actor = string(author.actor_id) ?? string(author.ap_id);
  const host = actor && URL.canParse(actor) ? new URL(actor).hostname : undefined;
  const community = record(row.community);
  const policy = community.comment_upvotes;
  const canUpvote =
    policy === undefined ||
    policy === "all" ||
    (policy === "local" && community.local === true) ||
    (policy === "subscribed" && record(row.community_actions).follow_state === "accepted");
  const voted = session.apiVersion === "v3" ? row.my_vote === 1 : record(row.comment_actions).vote_is_upvote === true;
  return {
    nativeId: "comment:" + c.id,
    nativePostId: String(postId),
    nativeUrl: session.instanceUrl + "/comment/" + c.id,
    parentNativeId: parent ? "comment:" + parent : undefined,
    kind: parent ? "reply" : "comment",
    body: string(c.content) ?? "",
    createdAt: string(c.published_at) ?? string(c.published),
    author: {
      id: id(c.creator_id) ? String(c.creator_id) : undefined,
      name: string(author.display_name) ?? string(author.name),
      username: host && string(author.name) ? String(author.name) + "@" + host : undefined,
    },
    likeCount: number(counts.upvotes),
    replyCount: number(counts.child_count),
    liked: voted,
    canReply: !p.locked && !c.locked,
    canLike: id(c.creator_id) && c.creator_id !== session.personId && canUpvote,
  };
}

async function currentTarget({ account, target }: SocialLikeRequest) {
  const postId = parseId(target.nativePostId);
  const commentId = target.nativeId.startsWith("comment:") ? parseId(target.nativeId.slice(8)) : undefined;
  if (!postId || !commentId) throw new LemmyError(400);
  const session = await sessionFor(account);
  const view = await lemmyRequest(session, "comment?id=" + commentId);
  const item = parseComment(session, record(view.comment_view), postId);
  if (!item || item.nativeId !== target.nativeId) throw new LemmyError(404);
  return { session, postId, commentId, item };
}

export class LemmyProvider implements SocialActivityProvider {
  readonly platform = "Lemmy";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const root = parseId(post.nativePostId);
    if (!root || (options.cursor !== undefined && !safeCursor(options.cursor)))
      return invalidRequest(this.platform, "Invalid post or cursor.");
    try {
      const session = await sessionFor(account);
      const v3 = session.apiVersion === "v3";
      const limit = Math.min(50, pageLimit(options.limit));
      const params = new URLSearchParams({ post_id: String(root), sort: v3 ? "New" : "new", limit: String(limit) });
      const pageNumber = options.cursor === undefined ? 1 : parseId(options.cursor);
      if (v3 && !pageNumber) return invalidRequest(this.platform, "Invalid page number.");
      if (options.cursor) params.set(v3 ? "page" : "page_cursor", options.cursor);
      const data = await lemmyRequest(session, "comment/list?" + params);
      const rows = v3 ? data.comments : data.items;
      if (!Array.isArray(rows)) return invalidResponse(this.platform);
      const comments: SocialComment[] = [];
      for (const row of rows) {
        const item = parseComment(session, record(row), root);
        if (item) comments.push(item);
      }
      const next = v3 ? (rows.length >= limit ? String(Number(pageNumber) + 1) : undefined) : string(data.next_page);
      return {
        ok: true,
        data: page(
          comments,
          next,
          "Comments and nested replies visible to the connected account on tracked Lemmy posts.",
        ),
      };
    } catch (error) {
      return rejected(error);
    }
  }
  async replyToComment(input: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    const text = trimmedReply(this.platform, input.text, 5000);
    if (typeof text !== "string") return text;
    let sent = false;
    try {
      const { session, postId, commentId, item } = await currentTarget(input);
      if (!item.canReply || !input.target.canReply) throw new LemmyError(403);
      sent = true;
      const data = await lemmyRequest(session, "comment", { post_id: postId, parent_id: commentId, content: text });
      const view = record(data.comment_view);
      const reply = parseComment(session, view, postId);
      if (
        !reply ||
        reply.parentNativeId !== input.target.nativeId ||
        record(view.comment).creator_id !== session.personId
      )
        return uncertainReply(this.platform);
      return {
        ok: true,
        data: {
          nativeId: reply.nativeId,
          nativeUrl: reply.nativeUrl,
          createdAt: reply.createdAt ?? new Date().toISOString(),
        },
      };
    } catch (error) {
      return rejected(error, sent);
    }
  }
  async likeItem(input: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    let sent = false;
    try {
      const { session, postId, commentId, item } = await currentTarget(input);
      if (!item.canLike || !input.target.canLike) throw new LemmyError(403);
      if (!item.liked) {
        sent = true;
        const data = await lemmyRequest(session, "comment/like", {
          comment_id: commentId,
          ...(session.apiVersion === "v3" ? { score: 1 } : { is_upvote: true }),
        });
        const liked = parseComment(session, record(data.comment_view), postId);
        if (!liked?.liked || liked.nativeId !== item.nativeId) return uncertainWrite(this.platform);
      }
      return { ok: true, data: { liked: true } };
    } catch (error) {
      return rejected(error, sent);
    }
  }
}
