import { openAsBlob } from "node:fs";

import {
  discordChannel,
  DiscordError,
  discordRequest,
  isSnowflake,
  messageUrl,
  noMentions,
  type DiscordCredentials,
} from "./client";
import { DISCORD_VALIDATION_RULES, validateDiscordContent } from "./validation";

import { record, number } from "../../social/shared";
import { PostError, PostErrorType } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { postAnalyticsResult } from "../../utils/analytics";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget } from "../../analytics";
import type { PostResult } from "../../types";
import type { Content, PostOptionsWithCredentials } from "../../types/post";

async function messageBody(content: Content) {
  const payload = { content: content.text, allowed_mentions: noMentions };
  if (!content.media?.length) return JSON.stringify(payload);
  const form = new FormData();
  const attachments = [];
  for (const [id, item] of content.media.entries()) {
    if (!item.path)
      throw new PostError(PostErrorType.PREPARATION_ERROR, "Discord attachments must first be downloaded.");
    const extension =
      item.contentType?.split("/")[1]?.replaceAll(/[^a-z0-9]/giu, "") || (item.type === "image" ? "jpg" : "mp4");
    const filename = `attachment-${id}.${extension}`;
    const blob = await openAsBlob(item.path, { type: item.contentType });
    attachments.push({ id, filename, description: item.type === "image" ? item.caption : undefined });
    form.append(`files[${id}]`, blob, filename);
  }
  form.append("payload_json", JSON.stringify({ ...payload, attachments }));
  return form;
}

export class DiscordPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  readonly #credentials: DiscordCredentials;
  private guildId?: string;
  constructor(options?: PostOptionsWithCredentials) {
    const { credentials, ...settings } = options?.discord ?? {};
    super("Discord", { common: options?.common, discord: settings }, "discord");
    if (!credentials)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Discord bot token and channel ID are required.");
    this.#credentials = credentials;
  }
  static getValidationRules() {
    return DISCORD_VALIDATION_RULES;
  }
  static validate = validateDiscordContent;

  async validateReadiness() {
    try {
      const channel = await discordChannel(this.#credentials);
      this.guildId = channel.guildId;
      return [];
    } catch (error) {
      return [
        readinessFailure(
          "discord",
          error instanceof DiscordError && [401, 403, 404].includes(error.response.status)
            ? new PostError(PostErrorType.CREDENTIALS_ERROR, error.message)
            : error,
        ),
      ];
    }
  }

  protected async postContent(content: Content): Promise<PostResult> {
    const validation = validateDiscordContent(content);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation);
    const { channelId } = this.#credentials;
    const body = await messageBody(content);
    try {
      // Always recheck the channel type after an inconclusive readiness probe.
      const { guildId: guild } = this.guildId ? { guildId: this.guildId } : await discordChannel(this.#credentials);
      const message = record(
        await discordRequest(this.#credentials, `/channels/${channelId}/messages`, { method: "POST", body }),
      );
      if (!isSnowflake(message.id) || message.channel_id !== channelId) throw new DiscordError(0);
      return { id: message.id, url: messageUrl(guild, channelId, message.id), error: PostErrorType.NO_ERROR };
    } catch (error) {
      if (!(error instanceof DiscordError)) throw error;
      const status = error.response.status;
      if (status === 429) throw new PostError(PostErrorType.RATE_LIMIT_ERROR, error.message);
      if (status === 401) throw new PostError(PostErrorType.CREDENTIALS_ERROR, error.message);
      throw new PostError(
        [400, 403, 404, 413].includes(status) ? PostErrorType.PUBLISH_REJECTED : PostErrorType.API_ERROR,
        error.message,
      );
    }
  }

  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ) {
    return Promise.all(
      targets.map(async ({ postId }) => {
        if (!isSnowflake(postId)) return postAnalyticsResult("discord", postId, "not_found");
        const channel = this.#credentials.channelId;
        const msg = record(
          await discordRequest(this.#credentials, `/channels/${channel}/messages/${postId}`, { signal }),
        );
        if (msg.id !== postId || msg.channel_id !== channel) throw new DiscordError(0);
        const reactions = msg.reactions ?? [];
        if (!Array.isArray(reactions)) throw new DiscordError(0);
        let total = 0;
        for (const reaction of reactions) {
          const count = number(record(reaction).count);
          if (count === undefined || count < 0) throw new DiscordError(0);
          total += count;
        }
        return postAnalyticsResult("discord", postId, "ok", {
          metrics: { likes: total },
          platformMetrics: { reactions: total },
        });
      }),
    );
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const { guildId } = await discordChannel(this.#credentials, signal);
    const guild = record(await discordRequest(this.#credentials, `/guilds/${guildId}?with_counts=true`, { signal }));
    if (guild.id !== guildId) throw new DiscordError(0);
    const members = number(guild.approximate_member_count);
    const online = number(guild.approximate_presence_count);
    return {
      platform: "discord",
      status: "ok",
      metrics: members === undefined ? {} : { followers: members },
      platformMetrics: {
        ...(members !== undefined && { approximate_member_count: members }),
        ...(online !== undefined && { approximate_presence_count: online }),
      },
      fetchedAt: new Date().toISOString(),
    };
  }
}
