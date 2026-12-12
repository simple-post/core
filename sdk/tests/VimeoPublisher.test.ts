import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { VimeoPublisher } from "../src/publishers/vimeo";
import { verifyVimeoAccount } from "../src/publishers/vimeo/client";
import { listSocialPostComments, replyToSocialComment } from "../src/social";
import { PostErrorType } from "../src/types";
import { validateContentForPlatform } from "../src/validation";

import type { Content, PostOptionsWithCredentials } from "../src/types/post";

const account = { platform: "vimeo", accountId: "a", platformAccountId: "123", accessToken: "secret" };
const credentials = { accessToken: account.accessToken };
const publisher = new VimeoPublisher({ vimeo: { credentials } });
const post = { nativePostId: "456" };
const profile = { user: { uri: "/users/123", name: "Team" }, scope: "public private upload edit interact" };
const session = {
  uri: "/videos/456",
  link: "https://vimeo.com/456",
  privacy: { view: "nobody" },
  upload: { approach: "tus", upload_link: "https://us-files.tus.vimeo.com/files/456?signature=hidden" },
};
const comment = {
  uri: "/videos/456/comments/7",
  text: "A question",
  created_on: "2025-01-01T10:00:00Z",
  user: { uri: "/users/2", name: "Pat" },
  metadata: { connections: { replies: { total: 1, options: ["GET", "POST"] } } },
};
let dir: string;
let path: string;
const content = (): Content => ({
  media: [{ type: "video", path, thumbnailUrl: "https://example.test/preview.jpg", thumbnailPath: "preview.jpg" }],
  text: "My video",
});
function publish(options?: PostOptionsWithCredentials) {
  const inspection = Promise.resolve({
    size: 4,
    contentType: "video/mp4",
    video: {
      size: 4,
      width: 1920,
      height: 1080,
      durationSec: 2,
      fps: 30,
      codec: "h264",
      pixelFormat: "yuv420p",
      sampleAspectRatio: "1:1",
    },
  });
  return publisher.post(content(), options, new Map([[`file:${path}`, inspection]]));
}
function accepted(position: number) {
  return new Response(null, { status: 204, headers: { "Upload-Offset": String(position), "Upload-Length": "4" } });
}
const request = jest.fn() as jest.MockedFunction<typeof fetch>;
const original = globalThis.fetch;
beforeAll(async () => {
  globalThis.fetch = request;
  dir = await mkdtemp(nodePath.join(tmpdir(), "vimeo-sdk-"));
  path = nodePath.join(dir, "clip.mp4");
  await writeFile(path, "abcd");
});
beforeEach(() => {
  request.mockReset();
});
afterAll(async () => {
  globalThis.fetch = original;
  await rm(dir, { recursive: true });
});

it("verifies the authenticated user's ID and required permissions without returning a secret", async () => {
  request
    .mockResolvedValueOnce(Response.json({ ...profile, access_token: "secret" }))
    .mockResolvedValueOnce(Response.json({ ...profile, scope: "public upload" }))
    .mockRejectedValueOnce(new Error("secret"));
  expect(await verifyVimeoAccount("secret")).toEqual({ id: "123", name: "Team", scope: profile.scope });
  await expect(verifyVimeoAccount("secret")).rejects.toMatchObject({ code: "permission_required" });
  await expect(verifyVimeoAccount("secret")).rejects.not.toThrow("secret");
});

it("requires a single video, rejects unsupported thumbnails and checks credentials before upload", async () => {
  expect(validateContentForPlatform("vimeo", {}).isValid).toBe(false);
  expect(
    validateContentForPlatform("vimeo", {
      media: [
        { type: "video", path },
        { type: "image", path },
      ],
    }).isValid,
  ).toBe(false);
  expect(validateContentForPlatform("vimeo", { media: [{ type: "video", path, thumbnailPath: path }] }).isValid).toBe(
    false,
  );
  request.mockResolvedValueOnce(Response.json({ error: "secret" }, { status: 401 }));
  expect(await publish()).toMatchObject({ error: PostErrorType.INVALID_CONTENT });
  expect(request).toHaveBeenCalledTimes(1);
});

it("rejects contradictory delivery options before an upload", async () => {
  for (const field of [
    { published: false },
    { publishMode: "draft" },
    { publishAt: "2030-01-01" },
    { privacyLevel: "private" },
    { visibility: "private" },
  ]) {
    expect(await publish({ vimeo: { credentials, privacyStatus: "public", ...field } })).toMatchObject({
      error: PostErrorType.INVALID_CONTENT,
    });
  }
  expect(request).not.toHaveBeenCalled();
});

it("defaults to private and resumes an interrupted PATCH on the same TUS resource using the accepted offset", async () => {
  request
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(Response.json(session))
    .mockRejectedValueOnce(new Error("network disconnected"))
    .mockResolvedValueOnce(accepted(2))
    .mockResolvedValueOnce(accepted(4));
  const result = await publish();
  expect(result).toMatchObject({
    id: "456",
    url: session.link,
    error: PostErrorType.NO_ERROR,
    extraData: { platformData: { privacyStatus: "private" } },
  });
  expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "PATCH", "HEAD", "PATCH"]);
  const [url, create] = request.mock.calls[1];
  expect(String(url)).toBe("https://api.vimeo.com/me/videos");
  expect(create?.headers).toHaveProperty("Authorization", "Bearer secret");
  expect(JSON.parse(String(create?.body))).toEqual({
    upload: { approach: "tus", size: "4" },
    privacy: { view: "nobody" },
    name: "Untitled video",
    description: "My video",
  });
  for (const [target, init] of request.mock.calls.slice(2)) {
    expect(String(target)).toBe(session.upload.upload_link);
    expect(init?.headers).not.toHaveProperty("Authorization");
    expect(init?.redirect).toBe("error");
  }
  expect(request.mock.calls[4][1]?.headers).toHaveProperty("Upload-Offset", "2");
  expect(request.mock.calls[4][1]?.body).toEqual(new Uint8Array([99, 100]));
  expect(JSON.stringify(result)).not.toContain("hidden");
});

it("uploads an unlisted video with title and preview metadata, retaining Vimeo's share link", async () => {
  request
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(
      Response.json({ ...session, privacy: { view: "unlisted" }, link: "https://vimeo.com/456/abc123" }),
    )
    .mockResolvedValueOnce(accepted(4));
  const options = { vimeo: { credentials, title: "First release", privacyStatus: "unlisted" as const } };
  const result = await publish(options);
  expect(result).toMatchObject({ url: "https://vimeo.com/456/abc123", error: PostErrorType.NO_ERROR });
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toMatchObject({
    name: "First release",
    privacy: { view: "unlisted" },
  });
});

it.each([
  { ...session, privacy: { view: "anybody" } },
  { ...session, upload: { upload_link: "http://tus.vimeo.com/secret" } },
  { ...session, upload: { upload_link: "https://us-files.tus.vimeo.com.evil.example/secret" } },
  { ...session, upload: { upload_link: "https://attacker@tus.vimeo.com/secret" } },
  { ...session, upload: { upload_link: "https://tus.vimeo.com:8443/secret" } },
])("refuses to transmit video bytes when privacy or destination is unsafe (%#)", async (response) => {
  request.mockResolvedValueOnce(Response.json(profile)).mockResolvedValueOnce(Response.json(response));
  const result = await publish();
  expect(result.error).toBe(PostErrorType.API_ERROR);
  expect(request).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(result)).not.toContain("secret");
});

it("does not recreate a video after an ambiguous upload or accept an impossible offset", async () => {
  request
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(accepted(6))
    .mockResolvedValueOnce(accepted(6));
  expect(await publish()).toMatchObject({
    error: PostErrorType.API_ERROR,
    message: expect.stringMatching(/before retrying/u),
  });
  expect(request).toHaveBeenCalledTimes(4);
});

it("reads video and account metrics, distinguishing unavailable fields, processing videos and rate limits", async () => {
  request
    .mockResolvedValueOnce(
      Response.json({
        uri: session.uri,
        stats: { plays: null },
        metadata: { connections: { likes: { total: 0 }, comments: { total: 3 } } },
      }),
    )
    .mockResolvedValueOnce(Response.json({ uri: "/videos/9", transcode: { status: "in_progress" } }))
    .mockResolvedValueOnce(Response.json({ error: "secret" }, { status: 429 }))
    .mockResolvedValueOnce(
      Response.json({
        uri: "/users/123",
        metadata: { connections: { videos: { total: 15 }, followers: { total: 30 }, following: { total: 8 } } },
      }),
    );
  const { results } = await publisher.getPostAnalytics([{ postId: "456" }, { postId: "9" }, { postId: "5" }]);
  expect(results[0].metrics).toEqual({ likes: 0, comments: 3 });
  expect(results.map(({ status }) => status)).toEqual(["ok", "pending", "rate_limited"]);
  expect(JSON.stringify(results)).not.toContain("secret");
  const { metrics } = await publisher.getAccountAnalytics();
  expect(metrics).toEqual({ posts: 15, followers: 30, following: 8 });
});

it("paginates comments and replies without following remote links, then replies in the original thread", async () => {
  request
    .mockResolvedValueOnce(Response.json({ data: [comment], paging: { next: "https://attacker.example/" } }))
    .mockResolvedValueOnce(Response.json({ data: [{ uri: "/videos/456/comments/8", text: "A reply" }] }))
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ uri: "/videos/456/comments/9", created_on: comment.created_on }));
  const first = await listSocialPostComments(account, post);
  if (!first.ok) throw new Error(first.error.message);
  expect(first.data.data[0]).toMatchObject({ nativeId: "7", replyCount: 1, author: { id: "2" }, canReply: true });
  const replies = await listSocialPostComments(account, post, { cursor: first.data.nextCursor });
  if (!replies.ok) throw new Error(replies.error.message);
  expect(replies.data.data[0]).toMatchObject({ parentNativeId: "7", kind: "reply", nativeId: "8" });
  await listSocialPostComments(account, post, { cursor: replies.data.nextCursor });
  expect(String(request.mock.calls[2][0])).toContain("/videos/456/comments?page=2");
  const reply = await replyToSocialComment({ account, target: replies.data.data[0], text: "  Answer " });
  expect(reply).toEqual({ ok: true, data: { nativeId: "9", createdAt: comment.created_on } });
  expect(String(request.mock.calls[3][0])).toBe("https://api.vimeo.com/videos/456/comments/7/replies");
  expect(request.mock.calls[3][1]).toMatchObject({
    method: "POST",
    body: JSON.stringify({ text: "Answer" }),
    redirect: "error",
  });
});

it("rejects foreign cursors and treats missing reply IDs as uncertain delivery", async () => {
  expect(await listSocialPostComments(account, post, { cursor: "https://example.org" })).toMatchObject({
    ok: false,
    error: { code: "invalid_request" },
  });
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json({ uri: "/videos/1/comments/5" }));
  const reply = await replyToSocialComment({
    account,
    target: { ...post, nativeId: "7", body: "Hi", canReply: true },
    text: "Thanks!",
  });
  expect(reply).toMatchObject({ ok: false, error: { code: "uncertain" } });
});
