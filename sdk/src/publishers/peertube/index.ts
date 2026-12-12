import { open } from "node:fs/promises";

import FormData from "form-data";

import {
  PeerTubeError,
  ownedVideo,
  parsePeerTubeCredentials,
  peerTubeRequest,
  verifyPeerTubeAccount,
  videoUuid,
  type PeerTubeCredentials,
} from "./client";
import { PEERTUBE_VALIDATION_RULES, peerTubeMetadata, validatePeerTubeContent } from "./validation";

import { number, record, string } from "../../social/shared";
import { PostError, PostErrorType, type PostResult } from "../../types";
import { AnalyticsError, numericFields, postAnalyticsResult } from "../../utils/analytics";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget, PostAnalytics } from "../../analytics";
import type { Content, PostOptionsWithCredentials } from "../../types/post";
import type { ValidationIssue } from "../../types/validation";

const VIDEO_TYPES: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "video/ogg": "ogv",
  "video/x-msvideo": "avi",
};
const PRIVACY = { private: 3, unlisted: 2, public: 1 };

function analyticsError(error: unknown): never {
  if (!(error instanceof PeerTubeError)) throw error;
  const statuses = {
    401: "credentials_error",
    403: "missing_permission",
    404: "not_found",
    429: "rate_limited",
  } as const;
  const status = statuses[error.status as keyof typeof statuses] ?? "error";
  throw new AnalyticsError(status, error.message);
}

export class PeerTubePublisher extends Publisher {
  static readonly mediaRequirement = "path" as const;
  static readonly validate = validatePeerTubeContent;
  static getValidationRules() {
    return PEERTUBE_VALIDATION_RULES;
  }
  private readonly auth: PeerTubeCredentials;

  constructor(options?: PostOptionsWithCredentials) {
    super("PeerTube", options, "peertube");
    try {
      this.auth = parsePeerTubeCredentials(options?.peertube?.credentials);
    } catch {
      throw new PostError(
        PostErrorType.CREDENTIALS_ERROR,
        "PeerTube requires an HTTPS instance, channel ID, channel name and authenticated access token.",
      );
    }
  }

  async validateReadiness(content: Content): Promise<ValidationIssue[]> {
    try {
      const { me } = await verifyPeerTubeAccount(this.auth);
      const size = content.media?.[0]?.size;
      const limits = [number(me.videoQuota), number(me.videoQuotaDaily)];
      if (size && limits.some((limit) => limit !== undefined && limit >= 0)) {
        const used = await peerTubeRequest(this.auth, "users/me/video-quota-used");
        const amounts = [number(used.videoQuotaUsed), number(used.videoQuotaUsedDaily)];
        if (limits.some((limit, index) => limit !== undefined && limit >= 0 && size + (amounts[index] ?? 0) > limit))
          throw new PeerTubeError(413);
      }
      return [];
    } catch (error) {
      return [
        {
          platform: "peertube",
          field: "account",
          severity: "error",
          code: "account_readiness_unverified",
          message: error instanceof PeerTubeError ? error.message : "Could not check the PeerTube channel.",
        },
      ];
    }
  }

  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const video = content.media?.[0];
    const contentType = video?.contentType ?? "";
    const extension = VIDEO_TYPES[contentType];
    if (video?.type !== "video" || !video.path || !extension)
      throw new PostError(
        PostErrorType.INVALID_CONTENT,
        "Prepare a local MP4, MOV, WebM, MKV, OGV or AVI video for PeerTube.",
      );
    const file = await open(video.path, "r").catch(() => {});
    if (!file) throw new PostError(PostErrorType.INVALID_CONTENT, "Could not open the PeerTube video.");
    let created = false;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size === 0 || stat.size !== video.size)
        throw new PostError(PostErrorType.INVALID_CONTENT, "The video changed after validation. Select it again.");
      const { name, description } = peerTubeMetadata(content, options?.peertube);
      const privacyStatus = options?.peertube?.privacyStatus ?? "private";
      const privacy = PRIVACY[privacyStatus];
      // Always stage privately. Verify the owner, channel and initial privacy
      // from a fresh read before enabling public or link-only access.
      const form = new FormData();
      form.append("name", name);
      if (description) form.append("description", description);
      form.append("channelId", String(this.auth.channelId));
      form.append("privacy", String(PRIVACY.private));
      form.append("waitTranscoding", "true");
      const stream = file.createReadStream({ autoClose: false, end: stat.size - 1 });
      let result;
      try {
        form.append("videofile", stream, { filename: `video.${extension}`, knownLength: stat.size, contentType });
        result = await peerTubeRequest(this.auth, "videos/upload", { data: form });
      } finally {
        stream.destroy();
      }
      created = true;
      const uuid = record(result.video).uuid;
      if (!videoUuid(uuid)) throw new PeerTubeError();
      const staged = await ownedVideo(this.auth, uuid);
      if (record(staged.video.privacy).id !== PRIVACY.private || staged.id !== record(result.video).id)
        throw new PeerTubeError();
      if (privacy !== PRIVACY.private) {
        await peerTubeRequest(this.auth, `videos/${uuid}`, { method: "PUT", data: { privacy } });
        const confirmed = await ownedVideo(this.auth, uuid);
        if (record(confirmed.video.privacy).id !== privacy) throw new PeerTubeError();
      }
      return {
        id: uuid,
        url: `${this.auth.instanceUrl}/videos/watch/${uuid}`,
        error: PostErrorType.NO_ERROR,
        extraData: { platformData: { privacyStatus } },
      };
    } catch (error) {
      if (error instanceof PostError) throw error;
      if (
        !created &&
        error instanceof PeerTubeError &&
        error.status &&
        [400, 401, 403, 413, 415, 422, 429].includes(error.status)
      ) {
        const kind =
          error.status === 429
            ? PostErrorType.RATE_LIMIT_ERROR
            : error.status === 401
              ? PostErrorType.CREDENTIALS_ERROR
              : PostErrorType.PUBLISH_REJECTED;
        throw new PostError(kind, error.message);
      }
      throw new PostError(
        PostErrorType.API_ERROR,
        "PeerTube may have saved the video. Check the channel and visibility before retrying.",
      );
    } finally {
      await file.close().catch(() => {});
    }
  }

  protected async fetchPostAnalytics(
    [{ postId }]: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<PostAnalytics[]> {
    const { video } = await ownedVideo(this.auth, postId, signal).catch(analyticsError);
    return [
      postAnalyticsResult("peertube", postId, "ok", {
        publishedAt: string(video.publishedAt),
        metrics: numericFields({ views: video.views, likes: video.likes, comments: video.comments }),
        platformMetrics: numericFields({ dislikes: video.dislikes }),
      }),
    ];
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const { accountName, channel } = await verifyPeerTubeAccount(this.auth, signal).catch(analyticsError);
    if (!/^[a-z0-9._-]+$/iu.test(accountName) || /^\.+$/u.test(accountName))
      throw new AnalyticsError("error", "Invalid PeerTube account name.");
    // PeerTube's search parameter matches the display name, not necessarily
    // the actor handle. Find the exact owned channel by numeric ID and name.
    let live;
    for (let start = 0; start < 1000; start += 100) {
      const query = new URLSearchParams({ withStats: "true", start: String(start), count: "100" });
      const result = await peerTubeRequest(this.auth, `accounts/${accountName}/video-channels?${query}`, {
        signal,
      }).catch(analyticsError);
      if (!Array.isArray(result.data)) throw new AnalyticsError("error", "Invalid PeerTube channel response.");
      live = result.data
        .map((item) => record(item))
        .find((item) => item.id === this.auth.channelId && item.name === this.auth.channelName);
      if (live || result.data.length < 100 || (typeof result.total === "number" && start + 100 >= result.total)) break;
    }
    if (!live) throw new AnalyticsError("not_found", "PeerTube did not return this channel.");
    return {
      platform: "peertube",
      status: "ok",
      fetchedAt: new Date().toISOString(),
      metrics: numericFields({
        followers: live.followersCount ?? channel.followersCount,
        posts: live.videosCount,
        totalViews: live.totalViews,
      }),
    };
  }
}
