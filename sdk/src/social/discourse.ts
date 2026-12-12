import { failure, invalidRequest, invalidResponse, page, pageLimit, record, string, uncertainWrite } from "./shared";

import { DiscourseError, forumOrigin, forumRequest, getTopic, positive, validId } from "../publishers/discourse/client";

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

function credentials(account: SocialActivityAccount) {
  return {
    apiKey: account.accessToken,
    username: account.username ?? "",
    instanceUrl: string(account.credentials?.instanceUrl) ?? "",
    categoryId: Number(account.credentials?.categoryId),
  };
}
const codes: Record<number, SocialActivityErrorCode> = {
  400: "invalid_request",
  401: "authentication",
  403: "permission_required",
  404: "not_found",
  422: "invalid_request",
  429: "rate_limited",
};
function rejected<T>(error: unknown, write = false): SocialActivityResult<T> {
  const status = error instanceof DiscourseError ? error.response.status : 0;
  if (write && !codes[status]) return uncertainWrite("Discourse");
  return failure(
    "Discourse",
    codes[status] ?? "transient",
    error instanceof DiscourseError ? error.message : "Discourse could not be reached.",
  );
}
function commentText(html: string) {
  return html
    .replaceAll(/<[^>]*>/gu, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

// Moderators can move topics and individual replies after Inbox has synced.
// Recheck both the category and the post's current topic-relative number.
async function verifyTarget(account: SocialActivityAccount, target: SocialComment, reply: boolean) {
  const root = target.nativePostId;
  const id = target.replyTarget?.postId;
  const postNumber = target.replyTarget?.postNumber;
  if (
    !validId(root) ||
    !positive(id) ||
    !positive(postNumber) ||
    postNumber <= 1 ||
    target.nativeId !== `${root}:${id}`
  )
    throw new DiscourseError(400);
  const auth = credentials(account);
  const topic = await getTopic(auth, root);
  if (reply && (topic.closed || topic.archived || record(topic.details).can_create_post === false))
    throw new DiscourseError(403);
  const stream = record(topic.post_stream);
  if (!Array.isArray(stream.stream) || !stream.stream.includes(id)) throw new DiscourseError(404);
  let rows = stream.posts;
  if (!Array.isArray(rows) || !rows.some((item) => record(item).id === id)) {
    const page = await forumRequest(auth, `/t/${root}/posts.json?post_ids%5B%5D=${id}`);
    rows = record(page.post_stream).posts;
  }
  const row = Array.isArray(rows) ? record(rows.find((item) => record(item).id === id)) : {};
  if (
    row.topic_id !== Number(root) ||
    row.post_number !== postNumber ||
    row.post_type !== 1 ||
    row.deleted_at ||
    row.hidden
  )
    throw new DiscourseError(404);
}

export class DiscourseProvider implements SocialActivityProvider {
  readonly platform = "Discourse";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const creds = credentials(account);
    const root = post.nativePostId;
    if (!validId(root) || (options.cursor !== undefined && !validId(options.cursor)))
      return invalidRequest(this.platform, "Invalid topic or cursor.");
    try {
      const topic = await getTopic(creds, root);
      const stream = record(topic.post_stream);
      if (!Array.isArray(stream.stream) || !stream.stream.every((id) => positive(id)) || !Array.isArray(stream.posts))
        return invalidResponse(this.platform);
      // The first stream ID belongs to the opening post. Use stable ID order even when moderation has changed display order.
      const ids = stream.stream
        .slice(1)
        .sort((a, b) => b - a)
        .filter((id) => !options.cursor || id < Number(options.cursor));
      const batch = ids.slice(0, Math.min(20, pageLimit(options.limit)));
      const posts = stream.posts.map((item) => record(item));
      const missing = batch.filter((id) => !posts.some((row) => row.id === id));
      if (missing.length > 0) {
        const query = new URLSearchParams();
        for (const id of missing) query.append("post_ids[]", String(id));
        const extra = await forumRequest(creds, `/t/${root}/posts.json?${query}`);
        const rows = record(extra.post_stream).posts;
        if (!Array.isArray(rows)) return invalidResponse(this.platform);
        posts.push(...rows.map((item) => record(item)));
      }
      const comments: SocialComment[] = [];
      for (const id of batch) {
        const row = posts.find((p) => p.id === id);
        if (
          !row ||
          row.topic_id !== Number(root) ||
          row.post_type !== 1 ||
          row.hidden ||
          row.deleted_at ||
          !positive(row.post_number) ||
          row.post_number === 1
        )
          continue;
        const actions = Array.isArray(row.actions_summary) ? row.actions_summary.map((item) => record(item)) : [];
        const like = actions.find((a) => a.id === 2);
        comments.push({
          nativeId: `${root}:${id}`,
          nativePostId: root,
          nativeUrl: `${forumOrigin(creds.instanceUrl)}/t/${root}/${row.post_number}`,
          body: string(row.raw) ?? commentText(string(row.cooked) ?? ""),
          createdAt: string(row.created_at),
          author: {
            id: positive(row.user_id) ? String(row.user_id) : undefined,
            name: string(row.name),
            username: string(row.username),
          },
          kind: positive(row.reply_to_post_number) && row.reply_to_post_number > 1 ? "reply" : "comment",
          replyTarget: { postNumber: row.post_number, postId: id },
          canReply: !topic.closed && !topic.archived && record(topic.details).can_create_post !== false,
          canLike: like?.can_act === true,
          liked: like?.acted === true,
        });
      }
      return { ok: true, data: page(comments, ids.length > batch.length ? String(batch.at(-1)) : undefined) };
    } catch (error) {
      return rejected(error);
    }
  }

  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    const root = target.nativePostId;
    const postNumber = target.replyTarget?.postNumber;
    if (!validId(root) || !positive(postNumber) || !text.trim())
      return invalidRequest(this.platform, "Invalid reply or topic.");
    const creds = credentials(account);
    try {
      await verifyTarget(account, target, true);
    } catch (error) {
      return rejected(error);
    }
    try {
      const post = await forumRequest(creds, "/posts.json", {
        topic_id: Number(root),
        reply_to_post_number: postNumber,
        raw: text,
      });
      if (!positive(post.id) || !positive(post.post_number) || post.topic_id !== Number(root))
        return uncertainWrite(this.platform);
      return {
        ok: true,
        data: {
          nativeId: `${root}:${post.id}`,
          nativeUrl: `${forumOrigin(creds.instanceUrl)}/t/${root}/${post.post_number}`,
          createdAt: string(post.created_at) ?? new Date().toISOString(),
        },
      };
    } catch (error) {
      return rejected(error, true);
    }
  }

  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    const id = target.replyTarget?.postId;
    if (!positive(id) || target.nativeId !== `${target.nativePostId}:${id}`)
      return invalidRequest(this.platform, "Invalid post.");
    try {
      await verifyTarget(account, target, false);
    } catch (error) {
      return rejected(error);
    }
    try {
      const post = await forumRequest(credentials(account), "/post_actions.json", { id, post_action_type_id: 2 });
      if (post.id !== id) return uncertainWrite(this.platform);
      return { ok: true, data: { liked: true } };
    } catch (error) {
      return rejected(error, true);
    }
  }
}
