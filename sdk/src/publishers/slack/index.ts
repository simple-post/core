import {
  getSlackRoot,
  messageId,
  postSlackText,
  reactionCount,
  slackChannel,
  SlackError,
  slackLink,
  slackTime,
  type SlackCredentials,
  type SlackDestination,
} from "./client";
import { postSlackFiles } from "./files";
import { SLACK_VALIDATION_RULES, slackText, validateSlackContent } from "./validation";

import { PostError, PostErrorType, type PostResult } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { postAnalyticsResult } from "../../utils/analytics";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget } from "../../analytics";
import type { Content, PostOptionsWithCredentials } from "../../types/post";

export class SlackPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  static readonly validate = validateSlackContent;
  static getValidationRules() {
    return SLACK_VALIDATION_RULES;
  }
  readonly #credentials: SlackCredentials;
  #destination?: SlackDestination;
  constructor(options?: PostOptionsWithCredentials) {
    const { credentials, ...settings } = options?.slack ?? {};
    super("Slack", { common: options?.common, slack: settings }, "slack");
    if (!credentials)
      throw new PostError(
        PostErrorType.CREDENTIALS_ERROR,
        "Provide a Slack workspace bot token, team ID and channel ID.",
      );
    this.#credentials = { ...credentials };
  }
  async validateReadiness() {
    try {
      this.#destination = await slackChannel(this.#credentials);
      return [];
    } catch (error) {
      this.#destination = undefined;
      return [
        readinessFailure(
          "slack",
          error instanceof SlackError && [401, 403, 404].includes(error.response.status)
            ? new PostError(PostErrorType.CREDENTIALS_ERROR, error.message)
            : error,
        ),
      ];
    }
  }
  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const validation = validateSlackContent(content, options?.slack);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation);
    const c = this.#credentials;
    try {
      const dest = this.#destination ?? (await slackChannel(c));
      this.#destination = undefined;
      const rootId = options?.slack?.replyToId;
      const root = rootId ? await getSlackRoot(c, dest, rootId) : undefined;
      const ts = content.media?.length
        ? await postSlackFiles(c, content, root?.ts)
        : await postSlackText(c, slackText(content.text ?? ""), root?.ts);
      return {
        id: messageId(c.channelId, ts),
        url: slackLink(dest, ts),
        error: PostErrorType.NO_ERROR,
        ...(rootId && { extraData: { platformData: { slackThreadId: rootId } } }),
      };
    } catch (error) {
      const cause = error instanceof SlackError ? error : new SlackError(0);
      switch (cause.response.status) {
        case 401: {
          throw new PostError(PostErrorType.CREDENTIALS_ERROR, cause.message);
        }
        case 429: {
          throw new PostError(PostErrorType.RATE_LIMIT_ERROR, cause.message);
        }
        case 503: {
          throw new PostError(PostErrorType.PREPARATION_ERROR, cause.message);
        }
        case 0: {
          throw new PostError(PostErrorType.API_ERROR, cause.message);
        }
        default: {
          throw new PostError(PostErrorType.PUBLISH_REJECTED, cause.message);
        }
      }
    }
  }
  protected async fetchPostAnalytics(
    [{ postId }]: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ) {
    const c = this.#credentials;
    const dest = await slackChannel(c, signal);
    const { ts, msg } = await getSlackRoot(c, dest, postId, signal);
    const likes = reactionCount(msg);
    const replies = msg.reply_count ?? 0;
    if (typeof replies !== "number" || !Number.isSafeInteger(replies) || replies < 0) throw new SlackError(503);
    return [
      postAnalyticsResult("slack", postId, "ok", {
        metrics: { likes, comments: replies },
        platformMetrics: { reactions: likes, reply_count: replies },
        publishedAt: slackTime(ts),
        url: slackLink(dest, ts),
      }),
    ];
  }
  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const { channel } = await slackChannel(this.#credentials, signal);
    const members = channel.num_members;
    if (typeof members !== "number" || !Number.isSafeInteger(members) || members < 0) throw new SlackError(503);
    return {
      platform: "slack",
      status: "ok",
      metrics: { followers: members },
      platformMetrics: { num_members: members },
      fetchedAt: new Date().toISOString(),
    };
  }
}
