import {
  failure,
  invalidRequest,
  page,
  pageLimit,
  string,
  trimmedReply,
  uncertainReply,
  type JsonRecord,
} from "./shared";

import {
  parseSteemId,
  readSteemAccount,
  sendSteemComment,
  steemContent,
  steemCredentials,
  steemDiscussion,
  SteemError,
  steemLink,
  steemTime,
  validPermlink,
  validSteemName,
} from "../publishers/steem/client";
import { containsSteemSecret } from "../publishers/steem/validation";

import type {
  SocialActivityAccount,
  SocialActivityCapability,
  SocialActivityPage,
  SocialActivityPostTarget,
  SocialActivityProvider,
  SocialActivityResult,
  SocialComment,
  SocialReply,
  SocialReplyRequest,
} from "../types/social";

function credentials(account: SocialActivityAccount) {
  if (account.username && account.username !== account.platformAccountId) throw new SteemError("authentication");
  return steemCredentials({ username: account.platformAccountId, postingKey: account.accessToken });
}

function failed(error: unknown): SocialActivityResult<never> {
  if (error instanceof SteemError) {
    if (error.code === "uncertain") return uncertainReply("Steem");
    if (error.code === "rejected") return invalidRequest("Steem", error.message);
    if (error.code !== "network") return { ok: false, error: { code: error.code, message: error.message } };
  }
  return failure("Steem", "transient", "could not retrieve the discussion.");
}

// Bridge returns the full indexed discussion. Keep only comments connected
// by parent edges to this account's exact root, excluding cycles and orphans.
function thread(rows: JsonRecord[], rootId: string, canReply: boolean) {
  const edges = new Map<string, SocialComment[]>();
  for (const row of rows) {
    if (
      !validSteemName(row.author) ||
      !validPermlink(row.permlink) ||
      !validSteemName(row.parent_author) ||
      !validPermlink(row.parent_permlink)
    )
      continue;
    const id = row.author + "/" + row.permlink;
    const parent = row.parent_author + "/" + row.parent_permlink;
    const children = edges.get(parent) ?? [];
    children.push({
      nativeId: id,
      nativePostId: rootId,
      nativeUrl: steemLink(rootId) + "#@" + id,
      body: string(row.body) ?? "",
      createdAt: steemTime(row.created),
      author: { id: row.author, username: row.author },
      kind: parent === rootId ? "comment" : "reply",
      parentNativeId: parent === rootId ? undefined : parent,
      canReply: canReply && row.allow_replies !== false,
    });
    edges.set(parent, children);
  }
  const seen = new Set([rootId]);
  const comments: SocialComment[] = [];
  for (const id of seen) {
    for (const child of edges.get(id) ?? []) {
      if (seen.has(child.nativeId)) continue;
      seen.add(child.nativeId);
      if (child.body.trim()) comments.push(child);
    }
  }
  return comments.sort(
    (a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || a.nativeId.localeCompare(b.nativeId),
  );
}

export class SteemProvider implements SocialActivityProvider {
  readonly platform = "steem";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const rootId = post.nativePostId;
    try {
      const auth = credentials(account);
      parseSteemId(rootId, auth.username);
      if (options.cursor !== undefined) parseSteemId(options.cursor);
      const root = await steemContent(rootId, auth.username);
      const comments = thread(await steemDiscussion(rootId, auth.username), rootId, root.allow_replies !== false);
      const start = options.cursor ? comments.findIndex((row) => row.nativeId === options.cursor) + 1 : 0;
      if (options.cursor && !start) return invalidRequest("Steem", "the discussion changed. Restart the refresh.");
      const selected = comments.slice(start, start + pageLimit(options.limit));
      const next = start + selected.length < comments.length ? selected.at(-1)?.nativeId : undefined;
      return {
        ok: true,
        data: page(selected, next, "Includes comments indexed by Steemit. Hidden comments may be absent."),
      };
    } catch (error) {
      return failed(error);
    }
  }

  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    const body = trimmedReply("Steem", text, 5000);
    if (typeof body !== "string") return body;
    if (!target.canReply || containsSteemSecret(body))
      return invalidRequest("Steem", "check the target and remove any private keys.");
    try {
      const auth = credentials(account);
      const root = parseSteemId(target.nativePostId, auth.username);
      parseSteemId(target.nativeId);
      const parent = await steemContent(target.nativeId);
      if (parent.root_author !== root.author || parent.root_permlink !== root.permlink || !parent.parent_author)
        throw new SteemError("invalid_request");
      const post = await steemContent(target.nativePostId, auth.username);
      if (parent.allow_replies === false || post.allow_replies === false) throw new SteemError("permission_required");
      await readSteemAccount(auth);
      const result = await sendSteemComment(auth, { parentId: target.nativeId, body });
      return {
        ok: true,
        data: {
          nativeId: result.id,
          createdAt: result.createdAt,
          nativeUrl: steemLink(target.nativePostId) + "#@" + result.id,
        },
      };
    } catch (error) {
      return failed(error);
    }
  }
}
