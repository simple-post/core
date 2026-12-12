import { load } from "cheerio";

import {
  bearer,
  invalidRequest,
  invalidResponse,
  number,
  page,
  pageLimit,
  record,
  requestJson,
  string,
  trimmedReply,
  uncertainReply,
  uncertainWrite,
} from "./shared";

import { literal, safeUrl, siteUrl, wordPressId } from "../publishers/wordpress/api";

import type {
  SocialActivityAccount,
  SocialActivityCapability,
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

function plainText(html: string): string {
  const document = load(html, {}, false);
  document("script,style").remove();
  document("br").replaceWith("\n");
  document("p").append("\n");
  return document.root().text().trim();
}

function parseComment(value: unknown, postId: string): SocialComment | undefined {
  const item = record(value);
  const nativeId = wordPressId(item.ID);
  const parentNativeId = wordPressId(record(item.parent).ID);
  const author = record(item.author);
  if (!nativeId || (item.post && wordPressId(record(item.post).ID) !== postId) || item.status !== "approved") return;
  return {
    nativeId,
    nativePostId: postId,
    parentNativeId,
    kind: parentNativeId ? "reply" : "comment",
    nativeUrl: safeUrl(item.URL),
    body: plainText(string(item.content) ?? string(item.raw_content) ?? ""),
    createdAt: string(item.date),
    author: {
      id: wordPressId(author.wpcom_id),
      name: string(author.name),
      username: string(author.wpcom_login),
      avatarUrl: safeUrl(author.avatar_URL),
    },
    likeCount: number(item.like_count),
    liked: item.i_like === true,
    canReply: true,
    canLike: typeof item.i_like === "boolean",
  };
}

export class WordPressProvider implements SocialActivityProvider {
  readonly platform = "WordPress.com";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes"]);
  }

  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const site = wordPressId(account.platformAccountId);
    const id = wordPressId(post.nativePostId);
    const cursor = options.cursor ?? "0";
    if (!site || !id || !/^\d{1,9}$/u.test(cursor))
      return invalidRequest(this.platform, "invalid site, post or comment cursor.");
    const limit = pageLimit(options.limit);
    const url = new URL(`${siteUrl(site)}/posts/${id}/replies/`);
    url.search = new URLSearchParams({
      number: String(limit),
      offset: cursor,
      order: "DESC",
      status: "approved",
      type: "comment",
      author_wpcom_data: "1",
    }).toString();
    const { result } = await requestJson(this.platform, url, { headers: bearer(account.accessToken) });
    if (!result.ok) return result;
    const values = result.data.comments;
    if (!Array.isArray(values)) return invalidResponse(this.platform);
    const comments = values.map((value) => parseComment(value, id)).filter((item): item is SocialComment => !!item);
    const next = Number(cursor) + values.length;
    const found = number(result.data.found);
    const more = values.length > 0 && (found === undefined ? values.length >= limit : next < found);
    return {
      ok: true,
      data: page(
        comments,
        more ? String(next) : undefined,
        "Approved WordPress.com comments and replies on tracked posts.",
      ),
    };
  }

  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    const site = wordPressId(account.platformAccountId);
    const id = wordPressId(target.nativeId);
    if (!site || !id || !target.canReply) return invalidRequest(this.platform, "invalid reply target.");
    const reply = trimmedReply(this.platform, text, 5000);
    if (typeof reply !== "string") return reply;
    const { result } = await requestJson(this.platform, new URL(`${siteUrl(site)}/comments/${id}/replies/new`), {
      method: "POST",
      headers: bearer(account.accessToken),
      body: new URLSearchParams({ content: literal(reply) }),
    });
    if (!result.ok) return result;
    const nativeId = wordPressId(result.data.ID);
    if (!nativeId || result.data.status !== "approved") return uncertainReply(this.platform);
    return {
      ok: true,
      data: {
        nativeId,
        nativeUrl: safeUrl(result.data.URL),
        createdAt: string(result.data.date) ?? new Date().toISOString(),
      },
    };
  }

  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    const site = wordPressId(account.platformAccountId);
    const id = wordPressId(target.nativeId);
    if (!site || !id || !target.canLike) return invalidRequest(this.platform, "invalid comment target.");
    const { result } = await requestJson(this.platform, new URL(`${siteUrl(site)}/comments/${id}/likes/new`), {
      method: "POST",
      headers: bearer(account.accessToken),
    });
    if (!result.ok) return result;
    if (result.data.i_like !== true) return uncertainWrite(this.platform);
    return { ok: true, data: { liked: true } };
  }
}
