import { z } from "zod";

import {
  record,
  string,
  number,
  safeCursor,
  failure,
  invalidRequest,
  invalidResponse,
  uncertainWrite,
  uncertainReply,
  page,
  pageLimit,
} from "./shared";

import {
  graph,
  nodeId,
  GitHubError,
  checkScope,
  scopeFields,
  type GitHubCredentials,
} from "../publishers/github/client";

import type {
  SocialActivityAccount,
  SocialActivityCapability,
  SocialActivityProvider,
  SocialActivityPage,
  SocialActivityPostTarget,
  SocialActivityResult,
  SocialComment,
  SocialReplyRequest,
  SocialReply,
  SocialLikeRequest,
  SocialLike,
  SocialActivityErrorCode,
} from "../types/social";

function credentials(account: SocialActivityAccount): GitHubCredentials {
  const c = account.credentials;
  return {
    repository: string(c?.repository) ?? "",
    category: string(c?.category) ?? "",
    repositoryId: string(c?.repositoryId),
    categoryId: string(c?.categoryId),
    actorId: string(c?.actorId),
    accessToken: account.accessToken,
  };
}
function rejected<T>(e: unknown, write = false): SocialActivityResult<T> {
  const status = e instanceof GitHubError ? e.response.status : 0;
  const known: Record<number, SocialActivityErrorCode> = {
    400: "invalid_request",
    401: "authentication",
    403: "permission_required",
    404: "not_found",
    429: "rate_limited",
  };
  if (write && !known[status]) return uncertainWrite("GitHub");
  return failure("GitHub", known[status] ?? "transient", e instanceof GitHubError ? e.message : "Request failed.");
}
const fields = `id bodyText url createdAt isMinimized deletedAt viewerCanReact author{login avatarUrl} reactions(first:1,content:THUMBS_UP){totalCount viewerHasReacted}`;
const pageInfo = "pageInfo{hasNextPage endCursor}";
const cursorSchema = z.object({
  root: z.string().refine(nodeId),
  parents: z.array(z.string().refine(nodeId)).max(10),
  next: z.string().max(512).optional(),
  after: z.string().max(512).optional(),
});
function pagination(root: string, cursor?: string): z.infer<typeof cursorSchema> | undefined {
  if (cursor === undefined) return { root, parents: [] };
  try {
    const data = cursorSchema.parse(JSON.parse(safeCursor(cursor) ?? ""));
    if (data.root === root && (data.parents.length > 0 || data.next)) return data;
  } catch {
    return;
  }
}
async function verify(c: GitHubCredentials, item: SocialComment, like: boolean) {
  if (!nodeId(item.nativeId) || !nodeId(item.nativePostId)) throw new GitHubError(400);
  const data = await graph(
    c,
    `query Target($id:ID!){node(id:$id){... on DiscussionComment{id isMinimized deletedAt viewerCanReact replyTo{id} discussion{${scopeFields}}}}}`,
    { id: item.nativeId },
  );
  const node = record(data.node),
    discussion = record(node.discussion);
  checkScope(c, item.nativePostId, discussion);
  if (
    node.id !== item.nativeId ||
    node.isMinimized !== false ||
    node.deletedAt ||
    discussion.locked !== false ||
    (like ? node.viewerCanReact !== true : discussion.closed !== false)
  )
    throw new GitHubError(403);
  const parent = string(record(node.replyTo).id);
  if (parent !== (item.parentNativeId ?? string(item.replyTarget?.parent))) throw new GitHubError(404);
  return parent ?? item.nativeId;
}
export class GitHubProvider implements SocialActivityProvider {
  readonly platform = "github";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const c = credentials(account),
      root = post.nativePostId;
    const cursor = pagination(root, options.cursor);
    if (!nodeId(root) || !cursor) return invalidRequest("GitHub", "invalid discussion ID or cursor.");
    const parent = cursor.parents[0];
    const limit = Math.min(10, pageLimit(options.limit));
    try {
      // One GraphQL query per page. Drain nested replies before advancing the root cursor.
      const query = parent
        ? `query Children($id:ID!,$limit:Int!,$after:String){node(id:$id){... on DiscussionComment{id isMinimized deletedAt discussion{${scopeFields}} replies(first:$limit,after:$after){${pageInfo} nodes{${fields} replyTo{id}}}}}}`
        : `query Comments($id:ID!,$limit:Int!,$after:String){node(id:$id){... on Discussion{${scopeFields} comments(first:$limit,after:$after){${pageInfo} nodes{${fields} replies(first:1){totalCount}}}}}}`;
      const data = await graph(c, query, { id: parent ?? root, limit, after: parent ? cursor.after : cursor.next });
      const node = record(data.node),
        discussion = parent ? record(node.discussion) : node;
      checkScope(c, root, discussion);
      if (parent && (node.id !== parent || node.isMinimized || node.deletedAt)) throw new GitHubError(404);
      const connection = record(parent ? node.replies : node.comments),
        info = record(connection.pageInfo);
      const more = info.hasNextPage === true ? string(info.endCursor) : undefined;
      if (
        !Array.isArray(connection.nodes) ||
        connection.nodes.length > limit ||
        typeof info.hasNextPage !== "boolean" ||
        (info.hasNextPage && !more)
      )
        return invalidResponse("GitHub");
      const comments: SocialComment[] = [];
      for (const raw of connection.nodes) {
        const row = record(raw);
        if (row.isMinimized || row.deletedAt) continue;
        if (!nodeId(row.id) || typeof row.bodyText !== "string" || (parent && record(row.replyTo).id !== parent))
          return invalidResponse("GitHub");
        const author = record(row.author);
        const replyCount = number(record(row.replies).totalCount);
        if (!parent && replyCount) cursor.parents.push(row.id);
        comments.push({
          nativeId: row.id,
          nativePostId: root,
          body: row.bodyText,
          nativeUrl: string(row.url),
          kind: parent ? "reply" : "comment",
          parentNativeId: parent,
          replyTarget: parent ? { parent } : undefined,
          createdAt: string(row.createdAt),
          author: { username: string(author.login), name: string(author.login), avatarUrl: string(author.avatarUrl) },
          canReply: discussion.locked === false && discussion.closed === false,
          canLike: discussion.locked === false && row.viewerCanReact === true,
          liked: record(row.reactions).viewerHasReacted === true,
          likeCount: number(record(row.reactions).totalCount),
          replyCount,
        });
      }
      if (parent) {
        cursor.after = more;
        if (!more) cursor.parents.shift();
      } else cursor.next = more;
      const next = cursor.parents.length > 0 || cursor.next ? JSON.stringify(cursor) : undefined;
      if (next && !safeCursor(next)) return invalidResponse("GitHub");
      return { ok: true, data: page(comments, next) };
    } catch (error) {
      return rejected(error);
    }
  }
  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    if (!target.canReply || !text.trim() || text.length > 65_000)
      return invalidRequest("GitHub", "choose an open discussion comment and add text.");
    const c = credentials(account);
    let write = false;
    try {
      const replyToId = await verify(c, target, false);
      write = true;
      const data = await graph(
        c,
        `mutation Reply($input:AddDiscussionCommentInput!){addDiscussionComment(input:$input){comment{id url createdAt}}}`,
        { input: { discussionId: target.nativePostId, replyToId, body: text } },
      );
      const comment = record(record(data.addDiscussionComment).comment);
      if (!nodeId(comment.id)) return uncertainReply("GitHub");
      return {
        ok: true,
        data: {
          nativeId: comment.id,
          nativeUrl: string(comment.url),
          createdAt: string(comment.createdAt) ?? new Date().toISOString(),
        },
      };
    } catch (error) {
      return rejected(error, write);
    }
  }
  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    if (!target.canLike) return invalidRequest("GitHub", "choose a comment open for reactions.");
    const c = credentials(account);
    let write = false;
    try {
      await verify(c, target, true);
      write = true;
      const data = await graph(
        c,
        `mutation Like($id:ID!){addReaction(input:{subjectId:$id,content:THUMBS_UP}){subject{id}}}`,
        { id: target.nativeId },
      );
      return record(record(data.addReaction).subject).id === target.nativeId
        ? { ok: true, data: { liked: true } }
        : uncertainWrite("GitHub");
    } catch (error) {
      return rejected(error, write);
    }
  }
}
