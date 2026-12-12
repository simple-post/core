import {
  record,
  string,
  number,
  safeCursor,
  failure,
  invalidRequest,
  invalidResponse,
  uncertainWrite,
  page,
  pageLimit,
  type JsonRecord,
} from "./shared";

import {
  ownedMessage,
  requireRoomAction,
  roomPermissions,
  eventId,
  getMessage,
  sendEvent,
  eventLink,
  matrixRequest,
  MatrixError,
  type MatrixCredentials,
} from "../publishers/matrix/client";

import type {
  SocialActivityAccount,
  SocialActivityCapability,
  SocialActivityProvider,
  SocialActivityPage,
  SocialActivityPostTarget,
  SocialActivityResult,
  SocialComment,
  SocialReplyRequest,
  SocialReply,
  SocialLikeRequest,
  SocialLike,
  SocialActivityErrorCode,
} from "../types/social";
function credentials(account: SocialActivityAccount): MatrixCredentials {
  const c = account.credentials;
  return {
    instanceUrl: string(c?.instanceUrl) ?? "",
    roomId: string(c?.roomId) ?? "",
    userId: string(c?.userId),
    accessToken: account.accessToken,
  };
}
function rejected<T>(e: unknown, write = false): SocialActivityResult<T> {
  const status = e instanceof MatrixError ? e.response.status : 0;
  const known: Record<number, SocialActivityErrorCode> = {
    400: "invalid_request",
    401: "authentication",
    403: "permission_required",
    404: "not_found",
    429: "rate_limited",
  };
  if (write && !known[status]) return uncertainWrite("Matrix");
  return failure("Matrix", known[status] ?? "transient", e instanceof MatrixError ? e.message : "Request failed.");
}
function inThread(c: MatrixCredentials, event: JsonRecord, root: string) {
  const content = record(event.content),
    relation = record(content["m.relates_to"]);
  return (
    event.type === "m.room.message" &&
    (!event.room_id || event.room_id === c.roomId) &&
    relation.rel_type === "m.thread" &&
    relation.event_id === root &&
    !record(event.unsigned).redacted_because &&
    event.event_id !== root &&
    string(event.sender) &&
    typeof content.body === "string"
  );
}
async function verify(c: MatrixCredentials, item: SocialComment, action: "canReply" | "canLike") {
  if (!eventId(item.nativeId) || !eventId(item.nativePostId)) throw new MatrixError(400);
  await ownedMessage(c, item.nativePostId);
  const msg = await getMessage(c, item.nativeId);
  if (!inThread(c, msg, item.nativePostId)) throw new MatrixError(404);
  // The room may have become private or encrypted while we fetched the thread.
  await requireRoomAction(c, action);
}
export class MatrixProvider implements SocialActivityProvider {
  readonly platform = "matrix";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const c = credentials(account),
      root = post.nativePostId;
    if (!eventId(root) || (options.cursor !== undefined && !safeCursor(options.cursor)))
      return invalidRequest("Matrix", "invalid event ID or cursor.");
    try {
      const message = await ownedMessage(c, root);
      const permissions = await roomPermissions(c, String(message.sender));
      const params = new URLSearchParams({ dir: "b", limit: String(pageLimit(options.limit)) });
      if (options.cursor) params.set("from", options.cursor);
      const result = await matrixRequest(
        c,
        `/client/v1/rooms/${encodeURIComponent(c.roomId)}/relations/${encodeURIComponent(root)}/m.thread/m.room.message?${params}`,
      );
      if (
        !Array.isArray(result.chunk) ||
        (result.next_batch && (!safeCursor(string(result.next_batch)) || result.next_batch === options.cursor))
      )
        return invalidResponse("Matrix");
      const comments: SocialComment[] = [];
      for (const raw of result.chunk) {
        const row = record(raw);
        if (!inThread(c, row, root) || !eventId(row.event_id)) continue;
        const content = record(row.content),
          relation = record(content["m.relates_to"]);
        const sender = String(row.sender);
        const parent = record(relation["m.in_reply_to"]).event_id;
        const ts = number(row.origin_server_ts);
        comments.push({
          nativeId: row.event_id,
          nativePostId: root,
          nativeUrl: eventLink(c, row.event_id),
          body: String(content.body),
          kind: "reply",
          parentNativeId: eventId(parent) && !relation.is_falling_back ? parent : root,
          createdAt: ts && ts > 0 && ts < 8_640_000_000_000_000 ? new Date(ts).toISOString() : undefined,
          author: { id: sender, username: sender, name: sender },
          ...permissions,
        });
      }
      return {
        ok: true,
        data: page(comments, string(result.next_batch), "Thread messages on the connected account's posts."),
      };
    } catch (error) {
      return rejected(error);
    }
  }
  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    if (!target.canReply || !text.trim() || text.length > 12_000)
      return invalidRequest("Matrix", "choose a thread reply and enter up to 12,000 characters.");
    const c = credentials(account);
    let write = false;
    try {
      await verify(c, target, "canReply");
      write = true;
      const id = await sendEvent(c, "m.room.message", {
        msgtype: "m.text",
        body: text.trim(),
        "m.mentions": {},
        "m.relates_to": {
          rel_type: "m.thread",
          event_id: target.nativePostId,
          "m.in_reply_to": { event_id: target.nativeId },
        },
      });
      return { ok: true, data: { nativeId: id, nativeUrl: eventLink(c, id), createdAt: new Date().toISOString() } };
    } catch (error) {
      return rejected(error, write);
    }
  }
  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    if (!target.canLike) return invalidRequest("Matrix", "choose a message open for reactions.");
    const c = credentials(account);
    let write = false;
    try {
      await verify(c, target, "canLike");
      write = true;
      await sendEvent(c, "m.reaction", {
        "m.relates_to": { rel_type: "m.annotation", event_id: target.nativeId, key: "👍" },
      });
      return { ok: true, data: { liked: true } };
    } catch (error) {
      return rejected(error, write);
    }
  }
}
