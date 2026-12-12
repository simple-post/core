import {
  failure,
  invalidRequest,
  page,
  pageLimit,
  record,
  safeCursor,
  string,
  uncertainWrite,
  type JsonRecord,
} from "./shared";

import {
  getSlackRoot,
  getSlackMessage,
  isSlackTs,
  messageId,
  parseMessageId,
  postSlackText,
  reactionCount,
  slackAccountId,
  slackApi,
  slackChannel,
  SlackError,
  slackLink,
  slackTime,
  type SlackCredentials,
} from "../publishers/slack/client";
import { slackText, validateSlackContent } from "../publishers/slack/validation";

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

function credentials(account: SocialActivityAccount): SlackCredentials {
  const c = record(account.credentials);
  if (
    typeof c.teamId !== "string" ||
    typeof c.channelId !== "string" ||
    (c.isPrivate !== undefined && typeof c.isPrivate !== "boolean") ||
    (c.botUserId !== undefined && !string(c.botUserId)) ||
    (c.installerId !== undefined && !string(c.installerId))
  )
    throw new SlackError(401);
  const auth = {
    botToken: account.accessToken,
    channelId: c.channelId,
    teamId: c.teamId,
    isPrivate: c.isPrivate === true,
    installerId: string(c.installerId),
    botUserId: string(c.botUserId),
  };
  if (slackAccountId(auth) !== account.platformAccountId) throw new SlackError(401);
  return auth;
}
function rejected<T>(error: unknown): SocialActivityResult<T> {
  const cause = error instanceof SlackError ? error : new SlackError(503);
  const status = cause.response.status;
  if (!status) return uncertainWrite("Slack");
  const codes: Record<number, SocialActivityErrorCode> = {
    400: "invalid_request",
    401: "authentication",
    403: "permission_required",
    404: "not_found",
    429: "rate_limited",
  };
  if (cause.retryAfterSeconds)
    return {
      ok: false,
      error: { code: "rate_limited", message: cause.message, retryAfterSeconds: cause.retryAfterSeconds },
    };
  return failure("Slack", codes[status] ?? "transient", cause.message);
}
function humanReply(msg: JsonRecord, root: string, botUserId: string) {
  return (
    msg.type === "message" &&
    msg.thread_ts === root &&
    msg.ts !== root &&
    isSlackTs(msg.ts) &&
    string(msg.user) &&
    msg.user !== botUserId &&
    !msg.bot_id &&
    !msg.hidden &&
    (!msg.subtype || ["file_share", "thread_broadcast", "me_message"].includes(String(msg.subtype)))
  );
}
async function verifiedTarget(account: SocialActivityAccount, target: SocialComment) {
  const c = credentials(account);
  const ts = parseMessageId(c.channelId, target.nativeId);
  const dest = await slackChannel(c);
  const root = await getSlackRoot(c, dest, target.nativePostId);
  const reply = await getSlackMessage(c, ts);
  if (!humanReply(reply, root.ts, dest.auth.botUserId) || (target.author?.id && reply.user !== target.author.id))
    throw new SlackError(404);
  return { c, ts, dest, root };
}
export class SlackProvider implements SocialActivityProvider {
  readonly platform = "slack";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    if (options.cursor !== undefined && !safeCursor(options.cursor)) return invalidRequest("Slack", "Invalid cursor.");
    try {
      const c = credentials(account);
      const dest = await slackChannel(c);
      const root = await getSlackRoot(c, dest, post.nativePostId);
      const coverage =
        "Human replies in the connected bot’s thread. Slack may limit unlisted installations to one page per minute.";
      if (
        !options.cursor &&
        (root.msg.reply_count === 0 ||
          (root.msg.reply_count === undefined && !root.msg.thread_ts && !root.msg.latest_reply))
      )
        return { ok: true, data: page([], undefined, coverage) };
      // Slack's first page includes the root, and unlisted apps get 15 items at most.
      const limit = Math.min(15, pageLimit(options.limit) + (options.cursor ? 0 : 1));
      const response = await slackApi(c.botToken, "conversations.replies", {
        channel: c.channelId,
        ts: root.ts,
        limit,
        ...(options.cursor && { cursor: options.cursor }),
      });
      if (!Array.isArray(response.messages)) throw new SlackError(503);
      const comments: SocialComment[] = [];
      for (const row of response.messages) {
        const msg = record(row);
        if (!humanReply(msg, root.ts, dest.auth.botUserId) || !isSlackTs(msg.ts)) continue;
        const reactions = Array.isArray(msg.reactions) ? msg.reactions : [];
        const liked = reactions.some((r) => {
          const reaction = record(r);
          return (
            reaction.name === "+1" && Array.isArray(reaction.users) && reaction.users.includes(dest.auth.botUserId)
          );
        });
        const text = string(msg.text);
        comments.push({
          nativeId: messageId(c.channelId, msg.ts),
          nativePostId: post.nativePostId,
          nativeUrl: slackLink(dest, msg.ts),
          kind: "comment",
          body: text?.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&") ?? "[Attachment]",
          createdAt: slackTime(msg.ts),
          author: { id: string(msg.user), name: string(msg.username) ?? string(msg.user) },
          likeCount: reactionCount(msg),
          canReply: true,
          canLike: true,
          liked,
        });
      }
      const next = string(record(response.response_metadata).next_cursor);
      if ((next && (!safeCursor(next) || next === options.cursor)) || (response.has_more === true && !next))
        throw new SlackError(503);
      return { ok: true, data: page(comments, next, coverage) };
    } catch (error) {
      return rejected(error);
    }
  }
  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    if (!target.canReply || !validateSlackContent({ text }).isValid)
      return invalidRequest("Slack", "Use 1–4,000 characters without broadcast mentions.");
    try {
      const { c, root, dest } = await verifiedTarget(account, target);
      // Slack has one level of threading. Always reference the parent rather than broadcasting a new message.
      const ts = await postSlackText(c, slackText(text), root.ts);
      return {
        ok: true,
        data: { nativeId: messageId(c.channelId, ts), nativeUrl: slackLink(dest, ts), createdAt: slackTime(ts) },
      };
    } catch (error) {
      return rejected(error);
    }
  }
  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    if (!target.canLike) return invalidRequest("Slack", "Choose an eligible Slack thread reply.");
    try {
      const { c, ts } = await verifiedTarget(account, target);
      await slackApi(c.botToken, "reactions.add", { name: "+1", channel: c.channelId, timestamp: ts });
      return { ok: true, data: { liked: true } };
    } catch (error) {
      return rejected(error);
    }
  }
}
