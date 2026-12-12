import { failure, invalidRequest, invalidResponse, page, pageLimit, record, string, uncertainWrite } from "./shared";

import { DiscordError, discordRequest, isSnowflake, messageUrl, noMentions } from "../publishers/discord/client";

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
  return { botToken: account.accessToken, channelId: account.platformAccountId };
}
function rejected<T>(error: unknown, write = false): SocialActivityResult<T> {
  const status = error instanceof DiscordError ? error.response.status : 0;
  if (write && (!status || status >= 500 || status === 408)) return uncertainWrite("Discord");
  const codes: Record<number, SocialActivityErrorCode> = {
    400: "invalid_request",
    401: "authentication",
    403: "permission_required",
    404: "not_found",
    429: "rate_limited",
  };
  return failure(
    "Discord",
    codes[status] ?? "transient",
    error instanceof DiscordError ? error.message : "Discord could not be reached.",
  );
}
export class DiscordProvider implements SocialActivityProvider {
  readonly platform = "Discord";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const channel = account.platformAccountId;
    const root = post.nativePostId;
    if (!isSnowflake(channel) || !isSnowflake(root) || (options.cursor !== undefined && !isSnowflake(options.cursor)))
      return invalidRequest(this.platform, "Invalid channel, message or cursor.");
    const limit = pageLimit(options.limit);
    const before = options.cursor ? `&before=${options.cursor}` : "";
    try {
      const data = await discordRequest(credentials(account), `/channels/${channel}/messages?limit=${limit}${before}`);
      if (!Array.isArray(data)) return invalidResponse(this.platform);
      const comments: SocialComment[] = [];
      let oldest = options.cursor;
      for (const raw of data) {
        const item = record(raw);
        if (!isSnowflake(item.id) || item.channel_id !== channel || (oldest && BigInt(item.id) >= BigInt(oldest)))
          return invalidResponse(this.platform);
        oldest = item.id;
        const reference = record(item.message_reference);
        if (
          item.type !== 19 ||
          reference.message_id !== root ||
          (reference.channel_id && reference.channel_id !== channel)
        )
          continue;
        const author = record(item.author);
        if (author.bot || (author.id && author.id === account.credentials?.botId)) continue;
        const reactions = Array.isArray(item.reactions) ? item.reactions : [];
        const liked = reactions.some((r) => record(record(r).emoji).name === "👍" && record(r).me === true);
        comments.push({
          nativeId: item.id,
          nativePostId: root,
          nativeUrl: messageUrl(account.credentials?.guildId, channel, item.id),
          body: string(item.content) ?? "[Attachment or unavailable message content]",
          createdAt: string(item.timestamp),
          author: { id: string(author.id), name: string(author.global_name), username: string(author.username) },
          canReply: true,
          canLike: true,
          liked,
        });
      }
      // Discord has no per-message replies endpoint. Only direct reply references enter Inbox.
      const next = data.length === limit && oldest && BigInt(oldest) > BigInt(root) ? oldest : undefined;
      return {
        ok: true,
        data: page(
          comments,
          next,
          "Direct human replies in this channel, newest first. Separate threads and nested replies are excluded.",
        ),
      };
    } catch (error) {
      return rejected(error);
    }
  }
  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    const channel = account.platformAccountId;
    if (!isSnowflake(channel) || !isSnowflake(target.nativeId) || !text.trim() || text.length > 2000)
      return invalidRequest(this.platform, "Choose a valid message and use 1–2,000 characters.");
    try {
      const message = record(
        await discordRequest(credentials(account), `/channels/${channel}/messages`, {
          method: "POST",
          body: JSON.stringify({
            content: text,
            allowed_mentions: noMentions,
            message_reference: { message_id: target.nativeId, fail_if_not_exists: true },
          }),
        }),
      );
      if (!isSnowflake(message.id) || message.channel_id !== channel) return uncertainWrite(this.platform);
      return {
        ok: true,
        data: {
          nativeId: message.id,
          nativeUrl: messageUrl(account.credentials?.guildId, channel, message.id),
          createdAt: string(message.timestamp) ?? new Date().toISOString(),
        },
      };
    } catch (error) {
      return rejected(error, true);
    }
  }
  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    const channel = account.platformAccountId;
    if (!isSnowflake(channel) || !isSnowflake(target.nativeId))
      return invalidRequest(this.platform, "Invalid message.");
    try {
      await discordRequest(
        credentials(account),
        `/channels/${channel}/messages/${target.nativeId}/reactions/%F0%9F%91%8D/@me`,
        { method: "PUT" },
      );
      return { ok: true, data: { liked: true } };
    } catch (error) {
      return rejected(error, true);
    }
  }
}
