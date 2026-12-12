import path from "node:path";

import axios from "axios";

import {
  connectPeerTube,
  refreshPeerTube,
  PeerTubePublisher,
  PostErrorType,
  listSocialPostComments,
  replyToSocialComment,
} from "../src";
import { publicInstanceLookup } from "../src/utils/public-instance";
import { validateContentForPlatform } from "../src/validation";

import type { Content, PeerTubeOptions } from "../src";

jest.mock("axios");

const instanceUrl = "https://video.example";
const destination = { instanceUrl, channelId: 8, channelName: "studio", accountId: 7 };
const credentials = { ...destination, accessToken: "example-token" };
const account = {
  platform: "peertube",
  accountId: "a",
  platformAccountId: instanceUrl + "#8",
  accessToken: "example-token",
  credentials: destination,
};
const channel = { id: 8, name: "studio", displayName: "Studio", isLocal: true, ownerAccountId: 7 };
const profile = { account: { id: 7, name: "ada" }, videoChannels: [channel] };
const uuid = "f39ca86f-188b-4941-bb14-33d336020b7f";
const video = {
  uuid,
  id: 12,
  channel,
  isLocal: true,
  account: profile.account,
  privacy: { id: 3 },
  commentsPolicy: { id: 1 },
};
const post = { nativePostId: uuid };
const comment = {
  id: 35,
  account: { id: 40, name: "b" },
  video: { uuid, id: 12 },
  text: "<p>Text &amp; more</p>",
  inReplyToCommentId: 31,
};
const local = { client_id: "local", client_secret: "client-secret" };
const tokens = {
  access_token: "new-access",
  refresh_token: "new-refresh",
  expires_in: 86_400,
  refresh_token_expires_in: 1_209_600,
};
const request = jest.mocked(axios.request);
const respond = (data: unknown, status = 200) => request.mockResolvedValueOnce({ data, status });
const publisher = new PeerTubePublisher({ peertube: { credentials } });
// eslint-disable-next-line unicorn/prefer-module -- Jest uses CommonJS.
const fixture = path.join(__dirname, "fixtures/portrait.mp4");
const content = (): Content => ({
  text: "Sample description",
  media: [{ type: "video", path: fixture, thumbnailUrl: "https://cdn.example/poster.jpg" }],
});
function publish(settings: PeerTubeOptions = {}) {
  return publisher.post(content(), { peertube: { ...settings, credentials } });
}

beforeEach(() => request.mockReset());
afterEach(() => jest.restoreAllMocks());

it.each([
  "http://video.example",
  "https://127.0.0.1",
  "https://[::1]",
  "https://secret@video.example",
  "https://example.internal",
  "https://video.example/elsewhere",
  "https://video.example:8443",
])("blocks unsafe origins before token exchange (%s)", async (url) => {
  await expect(connectPeerTube({ instanceUrl: url, refreshToken: "refresh", channelName: "studio" })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it("rotates the supplied refresh token and pins a verified destination without accepting an alternate origin", async () => {
  respond(local);
  respond(tokens);
  respond(profile);
  const result = await connectPeerTube({
    instanceUrl: instanceUrl + "/",
    refreshToken: "refresh",
    channelName: "studio",
  });
  expect(result).toMatchObject({
    destination,
    platformAccountId: account.platformAccountId,
    username: "studio@video.example",
    accessToken: "new-access",
    refreshToken: "new-refresh",
  });
  expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
  expect(request.mock.calls[0][0].url).toBe(instanceUrl + "/api/v1/oauth-clients/local");
  expect(request.mock.calls[1][0].headers).not.toHaveProperty("Authorization");
  const form = request.mock.calls[1][0].data;
  if (!(form instanceof URLSearchParams)) throw new TypeError("Expected form-encoded token request");
  expect(Object.fromEntries(form)).toEqual({
    ...local,
    grant_type: "refresh_token",
    refresh_token: "refresh",
  });
  expect(request.mock.calls[2][0].headers).toHaveProperty("Authorization", "Bearer new-access");
  for (const [options] of request.mock.calls)
    expect(options).toMatchObject({ lookup: publicInstanceLookup, maxRedirects: 0, proxy: false });
  respond(local);
  respond(tokens);
  respond({ ...profile, videoChannels: [{ ...channel, id: 9 }] });
  await expect(refreshPeerTube(destination, result.refreshToken)).rejects.toMatchObject({ status: 403 });
});

it("never stores a channel owned by someone else, and redacts transport messages", async () => {
  respond(local);
  respond(tokens);
  respond({ ...profile, videoChannels: [{ ...channel, ownerAccountId: 10 }] });
  const input = { instanceUrl, refreshToken: "refresh", channelName: "studio" };
  await expect(connectPeerTube(input)).rejects.toMatchObject({ status: 403 });
  request.mockRejectedValueOnce(new Error("client-secret new-access"));
  await expect(connectPeerTube(input)).rejects.not.toThrow("client-secret");
});

it("rejects unsupported delivery overrides, bad metadata and invalid media before uploading", () => {
  for (const bad of [
    { publishMode: "draft" },
    { privacyStatus: "public", visibility: "private" },
    { channelId: 1 },
    { published: false },
    { title: "xy" },
    { description: "x".repeat(10_001) },
  ]) {
    expect(validateContentForPlatform("peertube", content(), { peertube: bad as PeerTubeOptions }).isValid).toBe(false);
  }
  expect(validateContentForPlatform("peertube", {}).isValid).toBe(false);
  expect(validateContentForPlatform("peertube", { media: [{ type: "image", path: fixture }] }).isValid).toBe(false);
  expect(
    validateContentForPlatform("peertube", {
      media: [
        { type: "video", path: fixture },
        { type: "video", path: fixture },
      ],
    }).isValid,
  ).toBe(false);
  expect(request).not.toHaveBeenCalled();
});

it("checks size against the user's remaining daily quota", async () => {
  respond({ ...profile, videoQuotaDaily: 1200 });
  respond({ videoQuotaUsedDaily: 1100 });
  const issues = await publisher.validateReadiness({ media: [{ type: "video", path: fixture, size: 101 }] });
  expect(issues[0]?.message).toContain("quota");
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([
  [undefined, 3],
  ["unlisted", 2],
  ["public", 1],
] as const)(
  "stages private bytes and publishes only the requested visibility %s",
  async (privacyStatus, visibility) => {
    respond(profile);
    respond({ video: { id: 12, uuid } });
    respond(video);
    if (visibility !== 3) {
      respond("", 204);
      respond({ ...video, privacy: { id: visibility } });
    }
    const result = await publish({ title: "My film", privacyStatus });
    expect(result).toMatchObject({
      id: uuid,
      error: PostErrorType.NO_ERROR,
      url: instanceUrl + "/videos/watch/" + uuid,
    });
    const upload = request.mock.calls[1][0];
    expect(upload).toMatchObject({
      url: instanceUrl + "/api/v1/videos/upload",
      method: "POST",
      maxRedirects: 0,
      proxy: false,
    });
    expect(upload.data).toHaveProperty(
      "_streams",
      expect.arrayContaining([
        "My film",
        "Sample description",
        "8",
        "3",
        "true",
        expect.stringContaining('name="videofile"; filename="video.mp4"'),
      ]),
    );
    if (visibility === 3) expect(request).toHaveBeenCalledTimes(3);
    else
      expect(request.mock.calls[3][0]).toMatchObject({
        url: instanceUrl + "/api/v1/videos/" + uuid,
        method: "PUT",
        data: { privacy: visibility },
      });
  },
);

it.each([
  { ...video, privacy: { id: 2 } },
  { ...video, channel: { ...channel, id: 9 } },
  { ...video, account: { id: 5 } },
  { ...video, isLocal: false },
])("does not change visibility after conflicting video readback (%#)", async (staged) => {
  respond(profile);
  respond({ video: { id: 12, uuid } });
  respond(staged);
  expect(await publish({ privacyStatus: "public" })).toMatchObject({ error: PostErrorType.API_ERROR });
  expect(request).toHaveBeenCalledTimes(3);
});

it("does not re-upload or echo secrets after an ambiguous write", async () => {
  respond(profile);
  request.mockRejectedValueOnce(new Error("example-token"));
  const result = await publish();
  expect(result.error).toBe(PostErrorType.API_ERROR);
  expect(JSON.stringify(result)).not.toContain("example-token");
  expect(request).toHaveBeenCalledTimes(2);
});

it("maps video and channel statistics while omitting unreported counters", async () => {
  respond({ ...video, views: 15, likes: 0, comments: null, dislikes: 3 });
  const { results } = await publisher.getPostAnalytics([{ postId: uuid }]);
  expect(results[0].metrics).toEqual({ views: 15, likes: 0 });
  expect(results[0].platformMetrics).toEqual({ dislikes: 3 });
  respond(profile);
  respond({ data: [{ ...channel, followersCount: 8, totalViews: 55, videosCount: 2 }] });
  expect(await publisher.getAccountAnalytics()).toMatchObject({
    status: "ok",
    metrics: { followers: 8, posts: 2, totalViews: 55 },
  });
  expect(request.mock.calls[2][0].url).toContain("/accounts/ada/video-channels?withStats=true");
  respond({ error: "example-token" }, 429);
  expect(await publisher.getPostAnalytics([{ postId: uuid }])).toMatchObject({ results: [{ status: "rate_limited" }] });
});

it("pages through owner comments, filters moderation holds and replies to a nested comment", async () => {
  respond(video);
  respond({ total: 3, data: [comment, { ...comment, id: 36, heldForReview: true }] });
  const result = await listSocialPostComments(account, post, { limit: 2 });
  if (!result.ok) throw new Error(result.error.message);
  expect(result.data).toMatchObject({
    nextCursor: "2",
    data: [{ nativeId: "35", parentNativeId: "31", kind: "reply", body: "Text & more", canReply: true }],
  });
  expect(request.mock.calls[1][0].url).toContain("videoId=12&videoChannelId=8");
  respond(video);
  respond(profile);
  respond({ comment: { id: 37, videoId: 12, inReplyToCommentId: 35 } });
  const target = result.data.data[0];
  expect(await replyToSocialComment({ account, target, text: " Thanks! " })).toMatchObject({
    ok: true,
    data: { nativeId: "37" },
  });
  expect(request.mock.calls[4][0]).toMatchObject({
    url: `${instanceUrl}/api/v1/videos/${uuid}/comments/35`,
    method: "POST",
    data: { text: "Thanks!" },
  });
  respond(video);
  respond(profile);
  respond({ comment: { id: 37, videoId: 20, inReplyToCommentId: 35 } });
  expect(await replyToSocialComment({ account, target, text: "Test" })).toMatchObject({
    ok: false,
    error: { code: "uncertain" },
  });
});

it("refuses a foreign cursor and a changed owner before any reply", async () => {
  expect(await listSocialPostComments(account, post, { cursor: "https://elsewhere.test/" })).toMatchObject({
    ok: false,
    error: { code: "invalid_request" },
  });
  respond({ ...video, account: { id: 99 } });
  expect(
    await replyToSocialComment({
      account,
      target: { ...post, nativeId: "5", body: "Hi", canReply: true },
      text: "Test",
    }),
  ).toMatchObject({ ok: false, error: { code: "permission_required" } });
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([429, 503])("retains a rotated pair when the subsequent profile lookup returns %i", async (status) => {
  respond(local);
  respond(tokens);
  respond({}, status);
  await expect(refreshPeerTube(destination, "old-refresh")).resolves.toMatchObject({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
  });
  expect(request).toHaveBeenCalledTimes(3);
});

it("does not bypass identity checks for a reply when the video itself is public", async () => {
  respond(video);
  respond({ ...profile, account: { id: 99, name: "someone-else" } });
  await expect(
    replyToSocialComment({
      account,
      target: { ...post, nativeId: "5", body: "Hi", canReply: true },
      text: "Thanks!",
    }),
  ).resolves.toMatchObject({ ok: false, error: { code: "permission_required" } });
  expect(request.mock.calls.every(([c]) => c.method === "GET")).toBe(true);
});
