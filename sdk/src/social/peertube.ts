import { load } from "cheerio";

import {
  failure,
  invalidRequest,
  invalidResponse,
  page,
  pageLimit,
  record,
  string,
  trimmedReply,
  uncertainReply,
} from "./shared";

import {
  ownedVideo,
  parsePeerTubeCredentials,
  PeerTubeError,
  peerTubeRequest,
  positiveId,
  verifyPeerTubeAccount,
  videoUuid,
} from "../publishers/peertube/client";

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
  return parsePeerTubeCredentials({ ...account.credentials, accessToken: account.accessToken });
}

function failed(error: unknown, write = false): SocialActivityResult<never> {
  const status = error instanceof PeerTubeError ? error.status : undefined;
  if (status === 401) return failure("PeerTube", "authentication", "reconnect the channel.");
  if (status === 403) return failure("PeerTube", "permission_required", "check ownership and comment settings.");
  if (status === 404) return failure("PeerTube", "not_found", "video or comment not found.");
  if (status === 429)
    return {
      ok: false,
      error: {
        code: "rate_limited",
        message: "PeerTube rate limit reached.",
        retryAfterSeconds: error instanceof PeerTubeError ? error.retryAfterSeconds : undefined,
      },
    };
  if (status === 400 || status === 422) return invalidRequest("PeerTube", "the server rejected this action.");
  return write ? uncertainReply("PeerTube") : failure("PeerTube", "transient", "could not retrieve the conversation.");
}

export class PeerTubeProvider implements SocialActivityProvider {
  readonly platform = "peertube";

  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies"]);
  }

  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const uuid = post.nativePostId;
    const start = options.cursor ?? "0";
    if (!videoUuid(uuid) || !/^\d{1,9}$/u.test(start)) return invalidRequest("PeerTube", "invalid video ID or cursor.");
    try {
      const auth = credentials(account);
      const { video, id } = await ownedVideo(auth, uuid);
      const count = Math.floor(pageLimit(options.limit));
      // The moderation feed is scoped to the authenticated owner. It returns
      // top-level comments and nested replies in one paged list.
      const params = new URLSearchParams({
        videoId: String(id),
        videoChannelId: String(auth.channelId),
        start,
        count: String(count),
        sort: "-createdAt",
        isHeldForReview: "false",
      });
      const result = await peerTubeRequest(auth, `users/me/videos/comments?${params}`);
      if (!Array.isArray(result.data) || result.data.length > count || typeof result.total !== "number")
        return invalidResponse("PeerTube");
      const comments: SocialComment[] = [];
      for (const row of result.data) {
        const comment = record(row);
        const source = record(comment.video);
        if (source.uuid !== uuid || source.id !== id || !positiveId(comment.id)) return invalidResponse("PeerTube");
        if (comment.heldForReview || comment.isDeleted || comment.deletedAt || !string(comment.text)) continue;
        const author = record(comment.account);
        const $ = load(String(comment.text));
        $("script,style").remove();
        $("br").replaceWith("\n");
        $("p").append("\n");
        const parent = positiveId(comment.inReplyToCommentId) ? String(comment.inReplyToCommentId) : undefined;
        let authorId: string | undefined;
        if (positiveId(author.id)) {
          authorId = author.id === record(video.account).id ? account.platformAccountId : String(author.id);
        }
        comments.push({
          nativeId: String(comment.id),
          nativePostId: uuid,
          author: { id: authorId, name: string(author.displayName), username: string(author.name) },
          body: $("body").text().trim(),
          createdAt: string(comment.createdAt),
          parentNativeId: parent,
          kind: parent ? "reply" : "comment",
          canReply: record(video.commentsPolicy).id !== 2 && video.commentsEnabled !== false,
        });
      }
      const next = Number(start) + result.data.length;
      return {
        ok: true,
        data: page(comments, result.data.length > 0 && next < result.total ? String(next) : undefined),
      };
    } catch (error) {
      return failed(error);
    }
  }

  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    const uuid = target.nativePostId;
    if (
      !target.canReply ||
      !videoUuid(uuid) ||
      !/^\d{1,15}$/u.test(target.nativeId) ||
      !positiveId(Number(target.nativeId))
    )
      return invalidRequest("PeerTube", "invalid reply target.");
    const body = trimmedReply("PeerTube", text, 10_000);
    if (typeof body !== "string") return body;
    let writing = false;
    try {
      const auth = credentials(account);
      const { id, video } = await ownedVideo(auth, uuid);
      if (record(video.commentsPolicy).id === 2 || video.commentsEnabled === false)
        return failure("PeerTube", "permission_required", "comments are disabled.");
      await verifyPeerTubeAccount(auth);
      writing = true;
      const result = await peerTubeRequest(auth, `videos/${uuid}/comments/${target.nativeId}`, {
        data: { text: body },
      });
      const reply = record(result.comment);
      if (!positiveId(reply.id) || reply.videoId !== id || String(reply.inReplyToCommentId) !== target.nativeId)
        return uncertainReply("PeerTube");
      return {
        ok: true,
        data: { nativeId: String(reply.id), createdAt: string(reply.createdAt) ?? new Date().toISOString() },
      };
    } catch (error) {
      return failed(error, writing);
    }
  }
}
