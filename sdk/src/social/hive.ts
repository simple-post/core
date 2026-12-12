import {
  failure,
  invalidRequest,
  number,
  page,
  pageLimit,
  safeCursor,
  string,
  uncertainReply,
  type JsonRecord,
} from "./shared";

import {
  hiveDate,
  hiveUrl,
  hiveDiscussion,
  HiveError,
  publishHiveComment,
  verifyHiveConnection,
} from "../publishers/hive/client";
import { hiveBytes, hiveKeyMaterial } from "../publishers/hive/validation";

import type {
  SocialActivityAccount,
  SocialActivityCapability,
  SocialActivityErrorCode,
  SocialActivityPage,
  SocialActivityPostTarget,
  SocialActivityProvider,
  SocialActivityResult,
  SocialComment,
  SocialReplyRequest,
  SocialReply,
} from "../types/social";

function credentials(account: SocialActivityAccount) {
  const username = string(account.credentials?.username) ?? account.username ?? account.platformAccountId;
  if (!username || username !== account.platformAccountId) throw new HiveError(401);
  return { username, postingKey: account.accessToken };
}
function rejected<T>(error: unknown): SocialActivityResult<T> {
  if (!(error instanceof HiveError)) return failure("Hive", "transient", "Could not contact Hive.");
  const codes: Record<number, SocialActivityErrorCode> = {
    400: "invalid_request",
    401: "authentication",
    404: "not_found",
    429: "rate_limited",
  };
  if (error.response.status === 0) return uncertainReply("Hive");
  return failure("Hive", codes[error.response.status] ?? "transient", error.message);
}
function toComment(postId: string, id: string, value: JsonRecord): SocialComment | undefined {
  const body = string(value.body);
  const createdAt = hiveDate(value.created);
  const username = string(value.author);
  if (!body?.trim() || !username || !createdAt) return;
  const parentNativeId = String(value.parent_author) + "/" + String(value.parent_permlink);
  return {
    nativeId: id,
    nativePostId: postId,
    nativeUrl: hiveUrl(postId, value.category, id),
    parentNativeId,
    kind: parentNativeId === postId ? "comment" : "reply",
    body,
    createdAt,
    author: { id: username, name: "@" + username, username },
    replyCount: number(value.children),
    canReply: Number(value.depth) < 255,
    canLike: false,
  };
}
export class HiveProvider implements SocialActivityProvider {
  readonly platform = "hive";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    if (options.cursor !== undefined && !safeCursor(options.cursor))
      return invalidRequest("Hive", "Invalid comment cursor.");
    try {
      const { username } = await verifyHiveConnection(credentials(account));
      const rows = await hiveDiscussion(username, post.nativePostId);
      const items: SocialComment[] = [];
      for (const [id, value] of rows) {
        const comment = toComment(post.nativePostId, id, value);
        if (comment) items.push(comment);
      }
      items.sort(
        (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.nativeId.localeCompare(a.nativeId),
      );
      const start = options.cursor === undefined ? 0 : items.findIndex((i) => i.nativeId === options.cursor) + 1;
      if (options.cursor && !start) return invalidRequest("Hive", "The discussion changed. Restart the refresh.");
      const data = items.slice(start, start + pageLimit(options.limit));
      const next = start + data.length < items.length ? data.at(-1)?.nativeId : undefined;
      return { ok: true, data: page(data, next, "Visible comments and replies on this Hive blog post.") };
    } catch (error) {
      return rejected(error);
    }
  }

  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    if (!target.canReply || !text.trim() || hiveBytes(text) > 60_000 || hiveKeyMaterial(text))
      return invalidRequest("Hive", "Check your comment and remove any private keys.");
    try {
      const c = credentials(account);
      const rows = await hiveDiscussion(c.username, target.nativePostId);
      const row = rows.get(target.nativeId);
      const current = row && toComment(target.nativePostId, target.nativeId, row);
      if (!current?.canReply) throw new HiveError(404);
      const result = await publishHiveComment(c, { body: text.trim(), parent: target.nativeId });
      return {
        ok: true,
        data: {
          nativeId: result.id,
          nativeUrl: hiveUrl(target.nativePostId, row?.category, result.id),
          createdAt: new Date().toISOString(),
        },
      };
    } catch (error) {
      return rejected(error);
    }
  }
}
