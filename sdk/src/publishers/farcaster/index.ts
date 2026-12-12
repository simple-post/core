import {
  activeSigner,
  castStorage,
  FarcasterError,
  getCast,
  link,
  messages,
  parseCast,
  sameCast,
  type Credentials,
} from "./client";
import { validateFarcasterContent, FARCASTER_VALIDATION_RULES } from "./validation";
import { publishCast, reaction } from "./write";

import { record, type JsonRecord } from "../../social/shared";
import { PostError, PostErrorType, type PostResult } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { postAnalyticsResult } from "../../utils/analytics";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget } from "../../analytics";
import type { Content, PostOptionsWithCredentials, QuoteTarget, RepostTarget } from "../../types/post";

async function scan(
  c: Credentials,
  method: string,
  query: Record<string, string>,
  visit: (row: JsonRecord) => void,
  signal?: AbortSignal,
) {
  let cursor: string | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < 10; i++) {
    const { items, next } = await messages(c, method, query, 500, cursor, signal);
    for (const entry of items) {
      if (record(entry.data).network !== "FARCASTER_NETWORK_MAINNET") throw new FarcasterError(502);
      visit(entry);
    }
    if (!next) return true;
    if (seen.has(next)) throw new FarcasterError(502);
    seen.add(next);
    cursor = next;
  }
  // An incomplete scan must not turn a large audience into a smaller number.
  return false;
}
function asPostError(error: unknown): never {
  if (!(error instanceof FarcasterError))
    throw new PostError(PostErrorType.API_ERROR, "Check Farcaster before retrying.");
  const { status } = error.response;
  if (status === 429) throw new PostError(PostErrorType.RATE_LIMIT_ERROR, error.message);
  if (status === 401) throw new PostError(PostErrorType.CREDENTIALS_ERROR, error.message);
  throw new PostError(
    error.uncertain || status >= 500 ? PostErrorType.API_ERROR : PostErrorType.PUBLISH_REJECTED,
    error.message,
  );
}
export class FarcasterPublisher extends Publisher {
  static readonly mediaRequirement = "either" as const;
  static getValidationRules() {
    return FARCASTER_VALIDATION_RULES;
  }
  static validate = validateFarcasterContent;
  readonly #credentials: Credentials;
  constructor(options?: PostOptionsWithCredentials) {
    super(
      "Farcaster",
      { common: options?.common, farcaster: { replyToId: options?.farcaster?.replyToId } },
      "farcaster",
    );
    if (!options?.farcaster?.credentials)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Provide Farcaster signer credentials.");
    this.#credentials = { ...options.farcaster.credentials };
  }
  async validateReadiness() {
    try {
      await activeSigner(this.#credentials);
      await castStorage(this.#credentials);
      return [];
    } catch (error) {
      return [readinessFailure("farcaster", error)];
    }
  }
  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const parent = options?.farcaster?.replyToId;
    const id = await publishCast(
      this.#credentials,
      content,
      parent ? { fid: Number(this.#credentials.fid), hash: parent } : undefined,
    ).catch(asPostError);
    return { id, url: link(id), error: PostErrorType.NO_ERROR };
  }
  protected async quoteContent(content: Content, target: QuoteTarget): Promise<PostResult> {
    const id = await publishCast(this.#credentials, content, undefined, {
      fid: Number(this.#credentials.fid),
      hash: target.postId,
    }).catch(asPostError);
    return { id, url: link(id), error: PostErrorType.NO_ERROR };
  }
  protected async repostContent(target: RepostTarget): Promise<PostResult> {
    const ref = { fid: Number(this.#credentials.fid), hash: target.postId };
    await getCast(this.#credentials, ref).catch(asPostError);
    const id = await reaction(this.#credentials, ref, "recast").catch(asPostError);
    return { id, url: link(ref.hash), error: PostErrorType.NO_ERROR };
  }
  protected async fetchPostAnalytics(
    targets: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ) {
    return Promise.all(
      targets.map(async ({ postId }) => {
        const c = this.#credentials;
        const root = await getCast(c, { fid: Number(c.fid), hash: postId }, signal);
        const likes = new Set<number>(),
          shares = new Set<number>(),
          replies = new Set<string>();
        const [allReplies, allReactions] = await Promise.all([
          scan(
            c,
            "castsByParent",
            { fid: c.fid, hash: postId },
            (row) => {
              const reply = parseCast(row);
              if (!sameCast(reply.body.parentCastId, root)) throw new FarcasterError(502);
              replies.add(reply.hash);
            },
            signal,
          ),
          scan(
            c,
            "reactionsByCast",
            { target_fid: c.fid, target_hash: postId },
            (row) => {
              const data = record(row.data),
                body = record(data.reactionBody);
              if (
                data.type !== "MESSAGE_TYPE_REACTION_ADD" ||
                typeof data.fid !== "number" ||
                !sameCast(body.targetCastId, root)
              )
                throw new FarcasterError(502);
              if (body.type === "REACTION_TYPE_LIKE") likes.add(data.fid);
              if (body.type === "REACTION_TYPE_RECAST") shares.add(data.fid);
            },
            signal,
          ),
        ]);
        return postAnalyticsResult("farcaster", postId, "ok", {
          publishedAt: root.createdAt,
          metrics: {
            ...(allReplies && { comments: replies.size }),
            ...(allReactions && { likes: likes.size, shares: shares.size }),
          },
        });
      }),
    );
  }
  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const c = this.#credentials;
    const posts = new Set<string>();
    const links = async (incoming: boolean) => {
      const ids = new Set<number>();
      const query: Record<string, string> = { link_type: "follow" };
      query[incoming ? "target_fid" : "fid"] = c.fid;
      const done = await scan(
        c,
        incoming ? "linksByTargetFid" : "linksByFid",
        query,
        (row) => {
          const data = record(row.data),
            body = record(data.linkBody);
          const other = incoming ? data.fid : body.targetFid;
          if (
            data.type !== "MESSAGE_TYPE_LINK_ADD" ||
            body.type !== "follow" ||
            (incoming ? body.targetFid : data.fid) !== Number(c.fid) ||
            typeof other !== "number"
          )
            throw new FarcasterError(502);
          ids.add(other);
        },
        signal,
      );
      return done ? ids.size : undefined;
    };
    const [allPosts, followers, following] = await Promise.all([
      scan(
        c,
        "castsByFid",
        { fid: c.fid },
        (row) => {
          const cast = parseCast(row);
          if (cast.fid !== Number(c.fid)) throw new FarcasterError(502);
          posts.add(cast.hash);
        },
        signal,
      ),
      links(true),
      links(false),
    ]);
    return {
      platform: "farcaster",
      status: "ok",
      metrics: {
        ...(allPosts && { posts: posts.size }),
        ...(followers !== undefined && { followers }),
        ...(following !== undefined && { following }),
      },
      platformMetrics: {},
      fetchedAt: new Date().toISOString(),
    };
  }
}
