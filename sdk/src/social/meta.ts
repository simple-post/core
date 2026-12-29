import {
  bearer,
  hasId,
  invalidRequest,
  invalidResponse,
  metaNext,
  number,
  page,
  pageLimit,
  record,
  requestJson,
  safeCursor,
  string,
  trimmedReply,
  uncertainReply,
  uncertainWrite,
  unsupported,
} from "./shared";

import type { JsonRecord, JsonRequestResult } from "./shared";
import type {
  MentionOptions,
  MentionPage,
  SocialActivityAccount,
  SocialActivityCapability,
  SocialActivityPage,
  SocialActivityPostTarget,
  SocialActivityProvider,
  SocialComment,
  SocialLike,
  SocialLikeRequest,
  SocialReply,
  SocialReplyRequest,
  SocialActivityResult,
} from "../types/social";

type MetaKind = "facebook" | "instagram" | "threads";
const META_ID = /^[0-9_]+$/u;

function comment(
  value: unknown,
  nativePostId: string,
  canReply: boolean,
  fallbackNativeUrl?: (nativeId: string) => string | undefined,
): SocialComment | null {
  const item = record(value);
  const id = string(item.id);
  if (!id) return null;
  const author = record(item.from);
  const username = string(author.username) ?? string(item.username);
  return {
    nativeId: id,
    nativePostId,
    nativeUrl: string(item.permalink_url) ?? string(item.permalink) ?? fallbackNativeUrl?.(id),
    body: string(item.message) ?? string(item.text) ?? "",
    createdAt: string(item.created_time) ?? string(item.timestamp),
    author: {
      id: string(author.id),
      name: string(author.name) ?? username,
      username,
    },
    likeCount: number(item.like_count),
    replyCount: number(item.comment_count),
    canReply,
  };
}

function instagramCommentUrl(postUrl: string | undefined, nativeId: string): string | undefined {
  if (!postUrl) return undefined;
  try {
    const url = new URL(postUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    // Instagram's comment edge does not return a permalink. Preserve the
    // post Visit link and use its supported comment identifier when present.
    url.searchParams.set("comment_id", nativeId);
    return url.toString();
  } catch {
    return undefined;
  }
}

export class MetaProvider implements SocialActivityProvider {
  readonly platform: string;
  private readonly kind: MetaKind;
  private readonly base: string;

  constructor(kind: MetaKind) {
    this.kind = kind;
    if (kind === "facebook") {
      this.platform = "Facebook";
      this.base = "https://graph.facebook.com/v25.0/";
    } else if (kind === "instagram") {
      this.platform = "Instagram";
      this.base = "https://graph.instagram.com/v25.0/";
    } else {
      this.platform = "Threads";
      this.base = "https://graph.threads.net/v1.0/";
    }
  }

  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    if (this.kind === "facebook") return new Set(["comments", "replies", "likes"]);
    if (this.kind === "instagram") return new Set(["comments", "replies"]);
    return new Set(["comments", "replies"]);
  }

  private url(path: string, params: Record<string, string> = {}, account?: SocialActivityAccount): URL {
    const page = this.kind === "instagram" && account?.credentials?.instagramLogin === "facebook";
    const url = new URL(path, page ? "https://graph.facebook.com/v25.0/" : this.base);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url;
  }

  private validId(value: string): boolean {
    return hasId(value, META_ID);
  }

  private metaPage<T>(
    body: JsonRecord,
    map: (value: unknown) => T | null,
    coverage?: string,
  ): SocialActivityPage<T> | null {
    if (!Array.isArray(body.data)) return null;
    return page(
      body.data.map((value) => map(value)).filter((value): value is T => value !== null),
      metaNext(body),
      coverage,
    );
  }

  async getInstagramMention(
    account: SocialActivityAccount,
    igId: string,
    mediaId: string,
    commentId?: string,
  ): Promise<SocialActivityResult<SocialComment | null>> {
    if (
      this.kind !== "facebook" ||
      ![igId, mediaId, ...(commentId ? [commentId] : [])].every((id) => /^\d{1,32}$/u.test(id)) ||
      !this.validId(account.platformAccountId)
    )
      return invalidRequest(this.platform, "the Instagram mention target is invalid.");
    const field = commentId ? "mentioned_comment" : "mentioned_media";
    const mentionField = commentId
      ? "mentioned_comment.comment_id(" + commentId + ")"
      : "mentioned_media.media_id(" + mediaId + ")";
    // Resolve through the authenticated Page on every delivery, including after a Page changes IG ownership.
    const read = (fields: string) =>
      requestJson(
        this.platform,
        this.url(account.platformAccountId, {
          fields: "instagram_business_account{id," + mentionField + "{" + fields + "}}",
        }),
        { headers: bearer(account.accessToken) },
      );
    let { result } = await read(
      commentId ? "id,text,timestamp,username,media{permalink}" : "id,caption,permalink,username,timestamp",
    );
    // Restricted mention objects may expose only the identifier and comment text or caption.
    if (!result.ok && result.error.code === "invalid_request") {
      ({ result } = await read(commentId ? "id,text" : "id,caption"));
    }
    if (!result.ok) return result;
    const owner = record(result.data.instagram_business_account);
    const row = record(owner[field]);
    if (owner.id !== igId || row.id !== (commentId ?? mediaId)) return { ok: true, data: null };
    return {
      ok: true,
      data: {
        nativeId: "ig-mention:" + (commentId ?? mediaId),
        nativePostId: mediaId,
        kind: "mention",
        body: string(row.text) ?? string(row.caption) ?? "",
        author: { username: string(row.username) },
        createdAt: string(row.timestamp),
        nativeUrl: string(row.permalink) ?? instagramCommentUrl(string(record(row.media).permalink), commentId ?? ""),
        canReply: true,
        replyTarget: { instagramMentionAccountId: igId, mediaId, commentId },
      },
    };
  }

  async listAccountMentions(
    account: SocialActivityAccount,
    options: MentionOptions,
  ): Promise<SocialActivityResult<MentionPage>> {
    if (this.kind === "instagram")
      return unsupported(this.platform, "tagged media with Instagram Login. Connect its linked Facebook Page");
    if (!this.validId(account.platformAccountId))
      return invalidRequest(this.platform, "the connected account ID is invalid.");
    const cursor = safeCursor(options.cursor);
    if (options.cursor && !cursor) return invalidRequest(this.platform, "the page cursor is invalid.");
    let managedInstagramId: string | undefined;
    if (options.instagramTags) {
      if (this.kind !== "facebook")
        return invalidRequest(this.platform, "Instagram tags require the linked Facebook Page.");
      const { result } = await requestJson(
        this.platform,
        this.url(account.platformAccountId, { fields: "instagram_business_account" }),
        { headers: bearer(account.accessToken) },
      );
      if (!result.ok) return result;
      managedInstagramId = string(record(result.data.instagram_business_account).id);
      if (!managedInstagramId) return { ok: true, data: page([]) };
      if (!this.validId(managedInstagramId)) return invalidResponse(this.platform);
    }
    let path = account.platformAccountId + "/tagged";
    let fields = "id,message,from,created_time,permalink_url";
    if (managedInstagramId) {
      path = managedInstagramId + "/tags";
      fields = "id,caption,username,timestamp,permalink";
    } else if (this.kind === "threads") {
      path = "me/mentions";
      fields = "id,text,username,timestamp,permalink";
    }
    const { result } = await requestJson(
      this.platform,
      this.url(path, { fields, limit: String(pageLimit(options.limit)), ...(cursor ? { after: cursor } : {}) }),
      { headers: bearer(account.accessToken) },
    );
    if (!result.ok) return result;
    const mapped = this.metaPage<SocialComment>(result.data, (value) => {
      const row = record(value);
      const id = string(row.id);
      if (!id || !this.validId(id)) return null;
      const item = comment(row, id, this.kind === "threads");
      if (!item) return null;
      return {
        ...item,
        nativeId: managedInstagramId ? "ig-tag:" + id : id,
        body: string(row.caption) ?? item.body,
        kind: this.kind === "threads" ? "mention" : "tag",
      };
    });
    return mapped ? { ok: true, data: { ...mapped, managedInstagramId } } : invalidResponse(this.platform);
  }

  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    if (!this.validId(post.nativePostId)) return invalidRequest(this.platform, "the post ID is invalid.");
    const cursor = safeCursor(options.cursor);
    if (options.cursor && !cursor) return invalidRequest(this.platform, "the page cursor is invalid.");
    let fields: string;
    if (this.kind === "facebook") {
      fields =
        "id,message,from{id,name},created_time,permalink_url,like_count,comment_count,can_comment,user_likes,parent";
    } else if (this.kind === "instagram") {
      fields =
        "id,text,timestamp,from,username,like_count,replies.limit(50){id,text,timestamp,from,username,like_count}";
    } else {
      fields = "id,text,timestamp,username,permalink,is_quote_post,quoted_post,replied_to,is_reply_owned_by_me";
    }
    const path = this.kind === "threads" ? `${post.nativePostId}/conversation` : `${post.nativePostId}/comments`;
    const response = await requestJson(
      this.platform,
      this.url(
        path,
        {
          fields,
          limit: String(pageLimit(options.limit)),
          ...(this.kind === "facebook" ? { filter: "stream" } : {}),
          ...(cursor ? { after: cursor } : {}),
        },
        account,
      ),
      { headers: bearer(account.accessToken) },
    );
    if (!response.result.ok) return response.result;
    const mapped = this.metaPage<SocialComment>(response.result.data, (value) => {
      const row = record(value);
      const item = comment(
        row,
        post.nativePostId,
        true,
        this.kind === "instagram" ? (id) => instagramCommentUrl(post.nativeUrl, id) : undefined,
      );
      if (!item) return null;
      if (this.kind === "facebook") {
        const parentNativeId = string(record(row.parent).id);
        return {
          ...item,
          kind: parentNativeId ? "reply" : "comment",
          parentNativeId,
          canReply: row.can_comment === true,
          canLike: true,
          liked: typeof row.user_likes === "boolean" ? row.user_likes : undefined,
        };
      }
      if (this.kind === "threads") {
        const quotedId = string(row.quoted_post) ?? string(record(row.quoted_post).id);
        return {
          ...item,
          kind: row.is_quote_post === true && quotedId === post.nativePostId ? "quote" : "reply",
          parentNativeId: string(record(row.replied_to).id) ?? string(row.replied_to),
          isOwnedByMe: typeof row.is_reply_owned_by_me === "boolean" ? row.is_reply_owned_by_me : undefined,
        };
      }
      return item;
    });
    if (!mapped) return invalidResponse(this.platform);
    // A truncated conversation must never look like a complete duplicate check.
    if (
      this.kind === "threads" &&
      (mapped.data.length !== (response.result.data.data as unknown[]).length ||
        (record(response.result.data.paging).next && !mapped.nextCursor))
    )
      return invalidResponse(this.platform);
    if (this.kind !== "instagram")
      return {
        ok: true as const,
        data:
          this.kind === "facebook"
            ? page(
                mapped.data,
                mapped.nextCursor,
                "Facebook returns comments in a stream that includes nested replies when available.",
              )
            : mapped,
      };

    // The Instagram comments edge returns first-level comments and may include
    // a bounded first page of child replies. Keep child rows readable without
    // claiming the inline expansion covers all of them.
    const rows = response.result.data.data;
    if (!Array.isArray(rows)) return invalidResponse(this.platform);
    const nested: SocialComment[] = rows.flatMap((value) => {
      const parent = record(value);
      const parentId = string(parent.id);
      if (!parentId) return [];
      const replies = record(parent.replies).data;
      return Array.isArray(replies)
        ? replies.flatMap((reply) => {
            const mapped = comment(reply, post.nativePostId, true, (id) => instagramCommentUrl(post.nativeUrl, id));
            return mapped
              ? [
                  {
                    ...mapped,
                    kind: "reply" as const,
                    parentNativeId: parentId,
                    replyTarget: { instagramParentId: parentId },
                  },
                ]
              : [];
          })
        : [];
    });
    return {
      ok: true as const,
      data: page(
        [...mapped.data, ...nested],
        mapped.nextCursor,
        nested.length > 0 ? "Instagram returns a bounded inline set of nested replies." : undefined,
      ),
    };
  }

  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    if (this.kind !== "facebook") return unsupported(this.platform, "comment likes");
    if (!this.validId(target.nativeId)) return invalidRequest(this.platform, "the comment ID is invalid.");
    const { result } = await requestJson(this.platform, this.url(`${target.nativeId}/likes`), {
      method: "POST",
      headers: bearer(account.accessToken),
    });
    if (!result.ok) return result;
    return result.data.success === true ? { ok: true, data: { liked: true } } : uncertainWrite(this.platform);
  }

  // A new container can take time to reach either the read or publish endpoint.
  // Only this exact rejection confirms the publish did not happen.
  private threadsContainerMissing({ response, body }: JsonRequestResult) {
    const error = record(body?.error);
    return response?.status === 400 && error.code === 24 && error.error_subcode === 4_279_009;
  }

  private async sendThreadsReply(
    token: string,
    targetId: string,
    text: string,
  ): Promise<SocialActivityResult<SocialReply>> {
    // Use the author of the grant, just as the /me/mentions read does.
    const headers = { ...bearer(token), "Content-Type": "application/json" };
    const create = await requestJson(this.platform, this.url("me/threads"), {
      method: "POST",
      headers,
      body: JSON.stringify({ media_type: "TEXT", text, reply_to_id: targetId }),
    });
    if (!create.result.ok) return this.threadsRejection(create, "create");
    const id = string(create.result.data.id);
    if (!id || !this.validId(id)) return uncertainReply(this.platform);

    // Poll the same text container. Never recreate it or retry an ambiguous write.
    for (const delay of [1000, 2000, 4000, 8000]) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      const check = await requestJson(this.platform, this.url(id, { fields: "status" }), { headers: bearer(token) });
      if (this.threadsContainerMissing(check)) continue;
      if (!check.result.ok) {
        if (check.result.error.code === "transient") continue;
        return this.threadsRejection(check, "check");
      }
      const status = check.result.data.status;
      if (status === "IN_PROGRESS") continue;
      if (status === "PUBLISHED") return uncertainReply(this.platform);
      if (status !== "READY" && status !== "FINISHED") {
        return invalidRequest(this.platform, "the reply container was not ready. No reply was published.");
      }

      const publish = await requestJson(this.platform, this.url("me/threads_publish"), {
        method: "POST",
        headers,
        body: JSON.stringify({ creation_id: id }),
      });
      if (this.threadsContainerMissing(publish)) continue;
      if (!publish.result.ok) return this.threadsRejection(publish, "publish");
      const nativeId = string(publish.result.data.id) ?? string(publish.result.data.post_id);
      return nativeId && this.validId(nativeId)
        ? { ok: true, data: { nativeId, createdAt: new Date().toISOString() } }
        : uncertainReply(this.platform);
    }
    return invalidRequest(this.platform, "the reply was not ready in time. No reply was published. Try again.");
  }

  private threadsRejection(
    { result, body }: JsonRequestResult,
    stage: "create" | "check" | "publish",
  ): SocialActivityResult<SocialReply> {
    if (result.ok) return uncertainReply(this.platform);
    if (result.error.code !== "invalid_request") return result;
    // Include only numeric provider diagnostics. Meta may echo a credential in its message.
    const error = record(body?.error);
    const codes = [error.code, error.error_subcode].filter((code) => Number.isSafeInteger(code)).join("/");
    return invalidRequest(this.platform, `could not ${stage} the reply${codes ? ` (Meta ${codes})` : ""}.`);
  }

  async replyToComment(request: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    const igId = string(request.target.replyTarget?.instagramMentionAccountId);
    if (igId && this.kind === "facebook") {
      const mediaId = string(request.target.replyTarget?.mediaId);
      const commentId = string(request.target.replyTarget?.commentId);
      if (!mediaId || ![igId, mediaId, ...(commentId ? [commentId] : [])].every((id) => /^\d{1,32}$/u.test(id)))
        return invalidRequest(this.platform, "the Instagram mention target is invalid.");
      const text = trimmedReply(this.platform, request.text, 2200);
      if (typeof text !== "string") return text;
      const { result } = await requestJson(this.platform, this.url(igId + "/mentions"), {
        method: "POST",
        headers: bearer(request.account.accessToken),
        body: new URLSearchParams({
          message: text,
          media_id: mediaId,
          ...(commentId ? { comment_id: commentId } : {}),
        }),
      });
      if (!result.ok) return result;
      const id = string(result.data.id);
      return id
        ? { ok: true, data: { nativeId: id, createdAt: new Date().toISOString() } }
        : uncertainReply<SocialReply>(this.platform);
    }
    if (!this.validId(request.target.nativeId)) return invalidRequest(this.platform, "the reply target is invalid.");
    let maximum = 8000;
    if (this.kind === "threads") maximum = 500;
    else if (this.kind === "instagram") maximum = 2200;
    const text = trimmedReply(this.platform, request.text, maximum);
    if (typeof text !== "string") return text;

    if (this.kind === "threads") {
      if (!this.validId(request.account.platformAccountId))
        return invalidRequest(this.platform, "the account ID is invalid.");
      return this.sendThreadsReply(request.account.accessToken, request.target.nativeId, text);
    }

    const parentId = string(request.target.replyTarget?.instagramParentId) ?? request.target.nativeId;
    if (!this.validId(parentId)) return invalidRequest(this.platform, "the Instagram reply parent is invalid.");
    const path = this.kind === "instagram" ? `${parentId}/replies` : `${request.target.nativeId}/comments`;
    const response = await requestJson(this.platform, this.url(path, {}, request.account), {
      method: "POST",
      headers: { ...bearer(request.account.accessToken), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ message: text }),
    });
    if (!response.result.ok) return response.result;
    const id = string(response.result.data.id);
    return id
      ? { ok: true as const, data: { nativeId: id, createdAt: new Date().toISOString() } }
      : uncertainReply<SocialReply>(this.platform);
  }
}
