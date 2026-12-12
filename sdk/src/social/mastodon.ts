import { load } from "cheerio";

import {
  failure,
  invalidRequest,
  invalidResponse,
  number,
  page,
  pageLimit,
  record,
  string,
  unsupported,
  uncertainReply,
  uncertainWrite,
} from "./shared";

import {
  createMastodonStatus,
  mastodonId,
  mastodonLink,
  mastodonQuotes,
  mastodonRequest,
  MastodonFailure,
  normalizeMastodonInstance,
} from "../publishers/mastodon/client";
import { mastodonLength } from "../publishers/mastodon/validation";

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

function credentials(account: SocialActivityAccount) {
  const instanceUrl = normalizeMastodonInstance(string(account.credentials?.instanceUrl) ?? "");
  return { instanceUrl, accessToken: account.accessToken };
}

function requestError(error: unknown, write = false): SocialActivityResult<never> {
  if (!(error instanceof MastodonFailure)) return invalidRequest("Mastodon", "the server configuration is invalid.");
  const code = error.statusCode;
  if (code === 401) return failure("Mastodon", "authentication", "reconnect this account.");
  if (code === 403) return failure("Mastodon", "permission_required", "check the access token scopes.");
  if (code === 404) return failure("Mastodon", "not_found", "the status is no longer available.");
  if (code === 429)
    return {
      ok: false,
      error: {
        code: "rate_limited",
        message: "Mastodon rate limit reached. Try again later.",
        retryAfterSeconds: error.retryAfterSeconds,
      },
    };
  if (code === 422 || code === 400) return invalidRequest("Mastodon", "the server rejected this action.");
  if (write) return uncertainWrite("Mastodon");
  return failure("Mastodon", "transient", "could not retrieve the conversation.");
}

function toComment(value: unknown, post: SocialActivityPostTarget, origin: string): SocialComment | null {
  const root = post.nativePostId;
  const item = record(value);
  const author = record(item.account);
  const acct = string(author.acct);
  const visibility = string(item.visibility);
  // Direct messages do not belong in the shared post inbox.
  if (
    !mastodonId(item.id) ||
    !mastodonId(author.id) ||
    !visibility ||
    !["public", "unlisted", "private"].includes(visibility)
  )
    return null;
  const $ = load(string(item.content) ?? "");
  $("script,style").remove();
  $("br").replaceWith("\n");
  $("p").append("\n\n");
  const text = $("body").text().trim();
  const body = [string(item.spoiler_text), text].filter(Boolean).join("\n");
  const parent = string(item.in_reply_to_id);
  const canReply = !!acct && /^\w+(?:@[\w.-]+)?$/u.test(acct);
  return {
    nativeId: item.id,
    nativePostId: root,
    parentNativeId: parent,
    nativeUrl: mastodonLink(item.url),
    body,
    kind: parent === root ? "comment" : "reply",
    createdAt: string(item.created_at),
    author: {
      id: `${origin}#${author.id}`,
      name: string(author.display_name),
      username: acct,
      avatarUrl: mastodonLink(author.avatar_static),
    },
    likeCount: number(item.favourites_count),
    replyCount: number(item.replies_count),
    liked: item.favourited === true,
    canLike: true,
    canReply,
    replyTarget: {
      acct,
      visibility:
        ["private", "unlisted"].find((v) => v === post.platformData?.visibility || v === visibility) ?? visibility,
    },
  };
}

export class MastodonProvider implements SocialActivityProvider {
  readonly platform = "Mastodon";

  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes", "quotes"]);
  }

  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const id = post.nativePostId;
    if (!mastodonId(id)) return invalidRequest(this.platform, "invalid status ID.");
    if (options.cursor !== undefined && !mastodonId(options.cursor))
      return invalidRequest(this.platform, "invalid cursor.");
    try {
      const auth = credentials(account);
      const context = await mastodonRequest(auth, `v1/statuses/${id}/context`);
      if (!Array.isArray(context.descendants)) return invalidResponse(this.platform);
      // The context endpoint has no server-side cursor. Local status IDs are
      // monotonically increasing, so new arrivals do not shift page boundaries.
      const after = BigInt(options.cursor ?? "0");
      const limit = pageLimit(options.limit);
      const items = context.descendants
        .map((item) => record(item))
        .filter(
          (status): status is Record<string, unknown> & { id: string } =>
            mastodonId(status.id) && BigInt(status.id) > after,
        )
        .sort((a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id));
      const batch = items.slice(0, limit);
      const comments = batch
        .map((status) => toComment(status, post, auth.instanceUrl))
        .filter((item): item is SocialComment => !!item);
      return {
        ok: true,
        data: page(
          comments,
          items.length > limit ? batch.at(-1)?.id : undefined,
          "Up to 4,096 replies visible on your Mastodon server. Direct messages are excluded.",
        ),
      };
    } catch (error) {
      return requestError(error);
    }
  }

  async listPostQuotes(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    if (post.platformData?.quotesAvailable === false) return unsupported(this.platform, "quotes");
    if (!mastodonId(post.nativePostId) || (options.cursor !== undefined && !mastodonId(options.cursor)))
      return invalidRequest(this.platform, "invalid quote request.");
    try {
      const auth = credentials(account);
      const { data, nextCursor } = await mastodonQuotes(
        auth,
        post.nativePostId,
        Math.min(pageLimit(options.limit), 40),
        options.cursor,
      );
      const quotes = data
        .map((value) => toComment(value, post, auth.instanceUrl))
        .filter((item): item is SocialComment => !!item)
        .map((item) => ({ ...item, kind: "quote" as const }));
      return { ok: true, data: page(quotes, nextCursor) };
    } catch (error) {
      return requestError(error);
    }
  }

  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    const acct = string(target.replyTarget?.acct);
    const visibility = string(target.replyTarget?.visibility);
    if (
      !mastodonId(target.nativeId) ||
      !target.canReply ||
      !acct ||
      !/^\w+(?:@[\w.-]+)?$/u.test(acct) ||
      !visibility ||
      !["public", "unlisted", "private"].includes(visibility)
    )
      return invalidRequest(this.platform, "invalid reply target.");
    const mention = `@${acct}`;
    const body = text.trim();
    const status = body.startsWith(mention + " ") ? body : `${mention} ${body}`;
    if (!body || mastodonLength(status) > 500)
      return invalidRequest(this.platform, "include a reply of up to 500 characters, including the author mention.");
    try {
      const auth = credentials(account);
      // Never promote a followers-only conversation to a public response.
      const reply = await createMastodonStatus(auth, { in_reply_to_id: target.nativeId, status, visibility });
      if (!mastodonId(reply.id)) return uncertainReply(this.platform);
      return {
        ok: true,
        data: {
          nativeId: reply.id,
          nativeUrl: mastodonLink(reply.url),
          createdAt: string(reply.created_at) ?? new Date().toISOString(),
        },
      };
    } catch (error) {
      return requestError(error, true);
    }
  }

  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    if (!mastodonId(target.nativeId)) return invalidRequest(this.platform, "invalid status ID.");
    try {
      const liked = await mastodonRequest(credentials(account), `v1/statuses/${target.nativeId}/favourite`, {
        data: {},
      });
      return liked.id === target.nativeId && liked.favourited === true
        ? { ok: true, data: { liked: true } }
        : uncertainWrite(this.platform);
    } catch (error) {
      return requestError(error, true);
    }
  }
}
