import { open } from "node:fs/promises";

import {
  roomReady,
  requireRoomAction,
  roomPath,
  ownedMessage,
  eventLink,
  sendEvent,
  matrixRequest,
  MatrixError,
  type MatrixCredentials,
} from "./client";
import { MATRIX_VALIDATION_RULES, validateMatrixContent } from "./validation";

import { number, record, isRecord, string, safeCursor, type JsonRecord } from "../../social/shared";
import { PostError, PostErrorType, type PostResult } from "../../types";
import { readinessFailure } from "../../utils/account-readiness";
import { postAnalyticsResult } from "../../utils/analytics";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget } from "../../analytics";
import type { Content, PostOptionsWithCredentials } from "../../types/post";

async function compose(c: MatrixCredentials, content: Content): Promise<JsonRecord> {
  const media = content.media?.[0];
  if (!media) return { msgtype: "m.text", body: content.text, "m.mentions": {} };
  if (!media.path)
    throw new PostError(PostErrorType.PREPARATION_ERROR, "Download the Matrix attachment before publishing.");
  const file = await open(media.path, "r");
  try {
    const { size } = await file.stat();
    if (size <= 0 || size > 50 * 1024 * 1024) throw new MatrixError(413);
    const mime = media.contentType || (media.type === "video" ? "video/mp4" : "image/jpeg");
    if (!/^(?:video|image)\/[a-z0-9+.-]+$/iu.test(mime)) throw new MatrixError(400);
    const filename = "attachment." + mime.split("/")[1];
    const data = await matrixRequest(c, `/media/v3/upload?filename=${encodeURIComponent(filename)}`, {
      file: file.createReadStream({ autoClose: false }),
      size,
      mime,
    });
    const url = string(data.content_uri);
    if (!url || !/^mxc:\/\/[^/?#\s]+\/[^/?#\s]+$/u.test(url)) throw new MatrixError(0);
    // A room may have changed encryption or membership during the upload.
    await requireRoomAction(c, "canReply");
    return {
      msgtype: media.type === "video" ? "m.video" : "m.image",
      body: content.text?.trim() || filename,
      filename,
      url,
      info: { mimetype: mime, size },
      "m.mentions": {},
    };
  } finally {
    await file.close();
  }
}

async function reactions(c: MatrixCredentials, id: string, signal?: AbortSignal) {
  let cursor: string | undefined;
  const senders = new Set<string>();
  for (let i = 0; i < 5; i++) {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("from", cursor);
    const result = await matrixRequest(
      c,
      `/client/v1/rooms/${encodeURIComponent(c.roomId)}/relations/${encodeURIComponent(id)}/m.annotation/m.reaction?${query}`,
      { signal },
    );
    if (!Array.isArray(result.chunk)) return;
    for (const entry of result.chunk) {
      const row = record(entry),
        rel = record(record(row.content)["m.relates_to"]);
      if (
        row.type === "m.reaction" &&
        rel.event_id === id &&
        rel.rel_type === "m.annotation" &&
        rel.key === "👍" &&
        typeof row.sender === "string"
      )
        senders.add(row.sender);
    }
    if (!result.next_batch) return senders.size;
    const next = safeCursor(string(result.next_batch));
    if (!next || next === cursor) return;
    cursor = next;
  }
}
export class MatrixPublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  static getValidationRules() {
    return MATRIX_VALIDATION_RULES;
  }
  static validate = validateMatrixContent;
  private readonly c: MatrixCredentials;
  constructor(options?: PostOptionsWithCredentials) {
    super("Matrix", options, "matrix");
    if (!options?.matrix?.credentials)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Provide Matrix credentials and a room ID.");
    this.c = options.matrix.credentials;
  }
  async validateReadiness() {
    try {
      await requireRoomAction(this.c, "canReply");
      return [];
    } catch (error) {
      return [
        readinessFailure(
          "matrix",
          error instanceof MatrixError && [400, 401, 403, 404].includes(error.response.status)
            ? new PostError(PostErrorType.CREDENTIALS_ERROR, error.message)
            : error,
        ),
      ];
    }
  }
  protected async postContent(content: Content): Promise<PostResult> {
    const validation = validateMatrixContent(content);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation);
    try {
      await requireRoomAction(this.c, "canReply");
      const message = await compose(this.c, content);
      const id = await sendEvent(this.c, "m.room.message", message);
      return { error: PostErrorType.NO_ERROR, id, url: eventLink(this.c, id) };
    } catch (error) {
      if (!(error instanceof MatrixError)) throw error;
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
        const msg = await ownedMessage(this.c, postId, signal);
        const comments = number(record(record(record(msg.unsigned)["m.relations"])["m.thread"]).count);
        const likes = await reactions(this.c, postId, signal);
        return postAnalyticsResult("matrix", postId, "ok", {
          metrics: { ...(comments !== undefined && { comments }), ...(likes !== undefined && { likes }) },
        });
      }),
    );
  }
  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const owner = await roomReady(this.c, signal);
    const members = await matrixRequest(this.c, roomPath(this.c) + "/joined_members", { signal });
    if (!isRecord(members.joined) || !Object.hasOwn(members.joined, owner)) throw new MatrixError(0);
    const total = Object.keys(members.joined).length;
    return {
      platform: "matrix",
      status: "ok",
      metrics: { followers: total },
      platformMetrics: { joinedMembers: total },
      fetchedAt: new Date().toISOString(),
    };
  }
}
