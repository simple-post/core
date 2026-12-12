import { failure, invalidRequest, number, page, pageLimit, record, string, uncertainWrite } from "./shared";

import {
  createdNote,
  misskeyId,
  misskeyObject,
  misskeyOrigin,
  misskeyPage,
  MisskeyFailure,
  noteAudience,
  noteLink,
  reactionTotal,
  reactToNote,
  readNote,
  restrictAudience,
} from "../publishers/misskey/client";
import { httpsLink } from "../utils/public-instance";

import type { JsonRecord } from "./shared";
import type { MisskeyCredentials } from "../publishers/misskey/client";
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
  const instanceUrl = misskeyOrigin(string(account.credentials?.instanceUrl) ?? "");
  if (account.platformAccountId.includes("#") && !account.platformAccountId.startsWith(instanceUrl + "#"))
    throw new MisskeyFailure(400);
  return { instanceUrl, accessToken: account.accessToken };
}

function requestError(error: unknown, writing = false): SocialActivityResult<never> {
  const status = error instanceof MisskeyFailure ? error.statusCode : undefined;
  if (status === 401) return failure("Misskey", "authentication", "reconnect this account.");
  if (status === 403)
    return failure("Misskey", "permission_required", "check API token permissions and audience restrictions.");
  if (status === 404) return failure("Misskey", "not_found", "the note is no longer available.");
  if (status === 429)
    return {
      ok: false,
      error: {
        code: "rate_limited",
        message: "Misskey rate limit reached. Try again later.",
        retryAfterSeconds: error instanceof MisskeyFailure ? error.retryAfterSeconds : undefined,
      },
    };
  if (status === 400 || status === 422) return invalidRequest("Misskey", "the server rejected this action.");
  return writing ? uncertainWrite("Misskey") : failure("Misskey", "transient", "could not retrieve the conversation.");
}

type Feed = "notes/replies" | "notes/renotes";
function matches(note: JsonRecord, root: string, feed: Feed) {
  if (note.isHidden || !noteAudience(note)) return false;
  if (feed === "notes/replies") return note.replyId === root;
  // The Renotes endpoint also contains plain shares. Keep only quotes.
  return (
    note.renoteId === root &&
    Boolean(string(note.text) || note.poll || (Array.isArray(note.fileIds) && note.fileIds.length > 0))
  );
}

function toComment(note: JsonRecord, root: string, feed: Feed, auth: MisskeyCredentials): SocialComment | null {
  const user = record(note.user);
  const username = string(user.username);
  if (!matches(note, root, feed) || !misskeyId(note.id) || !misskeyId(user.id)) return null;
  const host = string(user.host);
  const reacted = !!string(note.myReaction);
  return {
    nativeId: note.id,
    nativePostId: root,
    nativeUrl: noteLink(auth, note.id),
    kind: feed === "notes/replies" ? "comment" : "quote",
    parentNativeId: feed === "notes/replies" ? root : undefined,
    body: [string(note.cw), string(note.text)].filter(Boolean).join("\n"),
    author: {
      id: auth.instanceUrl + "#" + user.id,
      name: string(user.name),
      username: username && host ? username + "@" + host : username,
      avatarUrl: httpsLink(user.avatarUrl),
    },
    createdAt: string(note.createdAt),
    likeCount: reactionTotal(note),
    replyCount: number(note.repliesCount),
    canReply: true,
    canLike: !reacted,
    liked: reacted,
    replyTarget: { origin: auth.instanceUrl, author: user.id, feed },
  };
}

async function list(
  feed: Feed,
  account: SocialActivityAccount,
  post: SocialActivityPostTarget,
  options: { cursor?: string; limit?: number } = {},
): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
  const root = post.nativePostId;
  if (!misskeyId(root) || (options.cursor !== undefined && !misskeyId(options.cursor)))
    return invalidRequest("Misskey", "invalid note ID or cursor.");
  try {
    const auth = credentials(account);
    const limit = pageLimit(options.limit);
    const rows = await misskeyPage(auth, feed, root, limit, options.cursor);
    const comments = rows
      .map((row) => toComment(row, root, feed, auth))
      .filter((item): item is SocialComment => !!item);
    const next = rows.at(-1)?.id;
    return {
      ok: true,
      data: page(
        comments,
        rows.length >= limit && misskeyId(next) && next !== options.cursor ? next : undefined,
        "Direct replies and quoted Renotes visible on your Misskey server. Specified-recipient notes are excluded.",
      ),
    };
  } catch (error) {
    return requestError(error);
  }
}

// Re-read the parent and child. An edited, stale or cross-instance reference
// must never select another conversation or widen the audience.
async function resolveTarget(account: SocialActivityAccount, target: SocialComment) {
  const auth = credentials(account);
  if (
    !misskeyId(target.nativeId) ||
    !misskeyId(target.nativePostId) ||
    target.replyTarget?.origin !== auth.instanceUrl ||
    !misskeyId(target.replyTarget.author)
  )
    throw new MisskeyFailure(400);
  const root = await readNote(auth, target.nativePostId);
  const audience = noteAudience(root);
  if (
    !audience ||
    (account.platformAccountId.startsWith(auth.instanceUrl + "#") &&
      account.platformAccountId !== auth.instanceUrl + "#" + root.userId)
  )
    throw new MisskeyFailure(400);
  const item = await readNote(auth, target.nativeId);
  const feed = target.replyTarget.feed === "notes/renotes" ? "notes/renotes" : "notes/replies";
  if (!matches(item, target.nativePostId, feed) || item.userId !== target.replyTarget.author)
    throw new MisskeyFailure(400);
  return { auth, item, audience: restrictAudience(audience, item) };
}

export class MisskeyProvider implements SocialActivityProvider {
  readonly platform = "Misskey";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes", "quotes"]);
  }
  listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options?: { cursor?: string; limit?: number },
  ) {
    return list("notes/replies", account, post, options);
  }
  listPostQuotes(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options?: { cursor?: string; limit?: number },
  ) {
    return list("notes/renotes", account, post, options);
  }
  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    if (!target.canReply || !text.trim() || [...text].length > 3000)
      return invalidRequest("Misskey", "enter a reply of up to 3,000 characters.");
    let writing = false;
    try {
      const { auth, audience } = await resolveTarget(account, target);
      const replyId = target.nativeId;
      writing = true;
      const result = await misskeyObject(auth, "notes/create", { ...audience, replyId, text });
      const reply = createdNote(result, { replyId });
      return {
        ok: true,
        data: {
          nativeId: reply.id,
          nativeUrl: noteLink(auth, reply.id),
          createdAt: string(record(result.createdNote).createdAt) ?? new Date().toISOString(),
        },
      };
    } catch (error) {
      return requestError(error, writing);
    }
  }
  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    let writing = false;
    try {
      const { auth, item } = await resolveTarget(account, target);
      // A second emoji can replace the existing one. Preserve any reaction.
      if (!string(item.myReaction)) {
        if (!target.canLike) return invalidRequest("Misskey", "refresh this note before reacting.");
        writing = true;
        await reactToNote(auth, target.nativeId);
      }
      return { ok: true, data: { liked: true } };
    } catch (error) {
      return requestError(error, writing);
    }
  }
}
