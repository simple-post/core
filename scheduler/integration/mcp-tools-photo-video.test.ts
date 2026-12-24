jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());

import { after } from "next/server";

import { GET as draftPhoto } from "@/app/mcp-ui/draft-photo/route";
import { POST as saveMp4, OPTIONS as videoOptions } from "@/app/mcp-ui/draft-video/route";
import { editorContentSchema } from "@/lib/mcp/extensions/contracts";
import { draftVideoMeta } from "@/lib/mcp/extensions/video-preview";
import { runPhotoVideoQueue } from "@/lib/photo-video/service";
import { prisma } from "@/lib/prisma";
import { POST as mcpRoute, modernRequest } from "@/tests/mcp-request";

import { createUser, errorText, mcp, mintMcpToken, removeUsers, type ToolResult } from "./support/harness";
import { MP4, STORAGE, WAV, WORKER, fetchCalls, installMediaFakes, objects, png } from "./support/media";

import type { Feature } from "@prisma/client";

const OWNER = "tm-video-owner";
const OTHER = "tm-video-other";
const VIDEO_ONLY = "tm-video-only";
const NO_ACCESS = "tm-video-none";
const USERS = [OWNER, OTHER, VIDEO_ONLY, NO_ACCESS];
const SCOPE = "accounts:read posts:read posts:validate posts:write";
const PHOTOS = ["https://photos.example.invalid/one.png", "https://photos.example.invalid/two.png"];
const TRACK = "https://files.example.invalid/track.wav";
const GONE = "This video project has expired or is unavailable.";
let restore: () => void;

type Video = {
  id: string;
  revision: number;
  status: string;
  project: { name: string; shots: { id: string; assetId: string }[] };
  assets: { id: string; url: string; kind?: string }[];
  video: { url: string; revision: number } | null;
  downloadUrl?: string;
};
/** App-only tools return their payload in _meta, next to the transport's server info. */
function appMeta(result: ToolResult) {
  const { "io.modelcontextprotocol/serverInfo": _server, ...meta } =
    (result as { _meta?: Record<string, unknown> })._meta ?? {};
  return meta;
}
async function toolNames(token: string) {
  const tools = await mcp(token).listTools();
  return tools.map((tool) => tool.name);
}
const project = (userId: string) => prisma.photoVideoProject.findMany({ where: { userId } });

async function user(id: string, features: Feature[], billing: "trial" | "none" = "trial") {
  await createUser(id, { features, billing });
  return mintMcpToken(id, SCOPE);
}
async function createVideo(token: string, requestKey: string) {
  return mcp(token).call<Video>("create_photo_video", { requestKey, photoUrls: PHOTOS });
}

let owner: string, other: string, videoOnly: string, noAccess: string;
beforeAll(async () => {
  restore = await installMediaFakes();
  process.env.PHOTO_VIDEO_ENABLED = "true";
  for (const url of PHOTOS) objects.set(url, { bytes: png, type: "image/png" });
  objects.set(TRACK, { bytes: WAV, type: "audio/wav" });
  await removeUsers(USERS);
  owner = await user(OWNER, ["VIDEO_EDITOR", "PLUGIN_EXTENSIONS"]);
  // A paid Stripe plan carries the voiceover allowance.
  await prisma.userSubscription.create({
    data: {
      userId: OWNER,
      stripeCustomerId: "cus_tm_video_owner",
      planKey: "basic",
      status: "active",
      currentPeriodStart: new Date(Date.now() - 86_400_000),
      currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000),
    },
  });
  other = await user(OTHER, ["VIDEO_EDITOR"]);
  videoOnly = await user(VIDEO_ONLY, ["VIDEO_EDITOR"], "none");
  noAccess = await user(NO_ACCESS, ["PLUGIN_EXTENSIONS"]);
});
beforeEach(() => {
  fetchCalls.length = 0;
});
afterAll(async () => {
  await prisma.storageDeletion.deleteMany({ where: { userId: { in: USERS } } });
  await removeUsers(USERS);
  restore();
  await prisma.$disconnect();
});

describe("project lifecycle", () => {
  it("creates a draft from photo URLs, storing normalized copies in the user's storage, idempotently", async () => {
    const video = await createVideo(owner, "tm-create");
    expect(video).toMatchObject({ revision: 0, status: "draft", video: null });
    expect(video.project.shots.map((shot) => shot.assetId)).toEqual(["photo-1", "photo-2"]);
    for (const asset of video.assets) {
      expect(asset.url.startsWith(`${STORAGE}/uploads/${OWNER}/`)).toBe(true);
      expect(objects.get(asset.url)?.type).toBe("image/jpeg");
    }
    expect(await createVideo(owner, "tm-create")).toMatchObject({ id: video.id });
    expect(await prisma.photoVideoProject.count({ where: { userId: OWNER, requestKey: "tm-create" } })).toBe(1);
  });

  it("reads, edits by prompt and saves manual edits at the expected revision", async () => {
    const video = await createVideo(owner, "tm-edit");
    expect(await mcp(owner).call("get_photo_video", { videoId: video.id })).toMatchObject({ id: video.id });

    const edited = await mcp(owner).call<Video>("update_photo_video", {
      videoId: video.id,
      expectedRevision: 0,
      settings: { title: "Harbour", order: ["shot-2", "shot-1"], secondsPerPhoto: 2 },
    });
    expect(edited).toMatchObject({ revision: 1, project: { name: "Harbour" } });
    expect(edited.project.shots.map((shot) => shot.id)).toEqual(["shot-2", "shot-1"]);

    const stale = await mcp(owner).raw("update_photo_video", {
      videoId: video.id,
      expectedRevision: 0,
      settings: { title: "Lost update" },
    });
    expect(errorText(stale)).toContain("The video changed. Open the latest version and try again.");

    const saved = await mcp(owner).call<Video>("save_photo_video_editor", {
      videoId: video.id,
      expectedRevision: 1,
      project: { ...edited.project, name: "Harbour, trimmed" },
    });
    expect(saved).toMatchObject({ revision: 2, project: { name: "Harbour, trimmed" } });

    const foreignShot = await mcp(owner).raw("save_photo_video_editor", {
      videoId: video.id,
      expectedRevision: 2,
      project: { ...saved.project, shots: [{ ...saved.project.shots[0], assetId: "not-in-project" }] },
    });
    expect(errorText(foreignShot)).toContain("Use the existing project photos and a cut of up to 30 seconds.");
    expect(await prisma.photoVideoProject.findUniqueOrThrow({ where: { id: video.id } })).toMatchObject({
      revision: 2,
    });
  });

  it("queues a render of the exact revision and publishes the worker's MP4 as the download", async () => {
    const video = await createVideo(owner, "tm-render");
    const stale = await mcp(owner).raw("render_photo_video", { videoId: video.id, expectedRevision: 3 });
    expect(errorText(stale)).toContain("The video changed. Open the latest version and try again.");

    const queued = await mcp(owner).call<Video>("render_photo_video", { videoId: video.id, expectedRevision: 0 });
    expect(queued.status).toBe("queued");
    expect(after).toHaveBeenCalled();
    expect(fetchCalls.filter((call) => call.startsWith(`POST ${WORKER}`))).toEqual([]);

    // after() is inert outside Next.js, so run the queued job as the deferred callback would.
    await runPhotoVideoQueue(video.id);
    expect(fetchCalls.filter((call) => call.startsWith(`POST ${WORKER}`))).toEqual([`POST ${WORKER}/v1/render`]);
    const ready = await mcp(owner).call<Video>("get_photo_video", { videoId: video.id });
    expect(ready).toMatchObject({ status: "ready", video: { revision: 0 } });
    expect(ready.downloadUrl?.startsWith(`${STORAGE}/uploads/${OWNER}/`)).toBe(true);
    expect(objects.get(ready.downloadUrl!)?.type).toBe("video/mp4");

    // A retry of the rendered revision is answered from the existing output.
    await mcp(owner).call("render_photo_video", { videoId: video.id, expectedRevision: 0 });
    expect(await prisma.photoVideoProject.findUniqueOrThrow({ where: { id: video.id } })).toMatchObject({
      renderAttempts: 1,
      renderState: "ready",
    });
  });

  it("reserves owned upload URLs, imports audio attachments and refuses other users' storage", async () => {
    const video = await createVideo(owner, "tm-upload");
    const reserved = appMeta(await mcp(owner).raw("prepare_photo_video_upload", { type: "image/png", size: 2048 }));
    expect(String(reserved.publicUrl).startsWith(`${STORAGE}/uploads/${OWNER}/`)).toBe(true);
    expect(String(reserved.uploadUrl)).toContain(String(reserved.publicUrl));
    const unsupported = await mcp(owner).raw("prepare_photo_video_upload", { type: "application/pdf", size: 2048 });
    expect(errorText(unsupported)).toContain("Choose a supported file up to 8 MB.");

    const file = (url: string) => ({ download_url: url, file_id: "file-1", mime_type: "audio/wav" });
    const track = appMeta(await mcp(owner).raw("prepare_photo_video_upload", { videoId: video.id, file: file(TRACK) }));
    expect(String(track.publicUrl).startsWith(`${STORAGE}/uploads/${OWNER}/`)).toBe(true);
    expect(objects.get(String(track.publicUrl))?.type).toBe("audio/wav");

    const foreign = `${STORAGE}/uploads/${OTHER}/track.wav`;
    objects.set(foreign, { bytes: WAV, type: "audio/wav" });
    const refused = await mcp(owner).raw("prepare_photo_video_upload", { videoId: video.id, file: file(foreign) });
    expect(refused.isError).toBe(true);
    expect(fetchCalls).not.toContain(`DOWNLOAD ${foreign}`);
  });

  it("reads project photos in chunks and prepares depth through the worker", async () => {
    const video = await createVideo(owner, "tm-preview");
    const chunk = appMeta(
      await mcp(owner).raw("read_photo_video_asset", { videoId: video.id, assetId: "photo-1", offset: 0 }),
    );
    const stored = objects.get(video.assets[0].url)!;
    expect(chunk).toEqual({ type: "image/jpeg", base64: stored.bytes.toString("base64"), next: null });
    const missing = await mcp(owner).raw("read_photo_video_asset", {
      videoId: video.id,
      assetId: "photo-9",
      offset: 0,
    });
    expect(errorText(missing)).toContain("Media unavailable.");

    const depth = appMeta(await mcp(owner).raw("prepare_photo_video_depth", { videoId: video.id, assetId: "photo-2" }));
    expect(depth.depthPng).toBe(png.toString("base64"));
    expect(fetchCalls).toContain(`POST ${WORKER}/v1/depth`);
  });
});

describe("voiceover", () => {
  it("reports the paid allowance and generates a track with the TTS worker", async () => {
    const video = await createVideo(owner, "tm-voice");
    expect(appMeta(await mcp(owner).raw("get_photo_video_voiceover_access"))).toEqual({ monthlyMinutes: 30 });

    const voice = appMeta(
      await mcp(owner).raw("generate_photo_video_voiceover", {
        videoId: video.id,
        speech: { text: "Welcome to the harbour.", voice: "marin" },
      }),
    ) as { id: string; url: string; name: string };
    expect(voice).toMatchObject({ name: "AI voiceover", url: expect.stringContaining(`${STORAGE}/uploads/${OWNER}/`) });
    expect(await prisma.videoVoiceoverGeneration.findUniqueOrThrow({ where: { id: voice.id } })).toMatchObject({
      userId: OWNER,
      projectId: video.id,
      seconds: 1,
      url: voice.url,
    });
    expect(fetchCalls.filter((call) => call.endsWith("/v1/voiceover"))).toEqual([
      `GET ${WORKER}/v1/voiceover`,
      `GET ${WORKER}/v1/voiceover`,
      `POST ${WORKER}/v1/voiceover`,
    ]);
    // The generated track previews before it is saved into the cut.
    const chunk = appMeta(
      await mcp(owner).raw("read_photo_video_asset", { videoId: video.id, assetId: voice.id, offset: 0 }),
    );
    expect(chunk).toMatchObject({ type: "audio/wav", next: null });
  });

  it("offers no voiceover on a trial and never calls the TTS worker", async () => {
    const video = await createVideo(other, "tm-voice-trial");
    expect(appMeta(await mcp(other).raw("get_photo_video_voiceover_access"))).toEqual({ monthlyMinutes: 0 });
    const refused = await mcp(other).raw("generate_photo_video_voiceover", {
      videoId: video.id,
      speech: { text: "Hello", voice: "sage" },
    });
    expect(errorText(refused)).toContain("AI voiceover is available on paid plans.");
    expect(fetchCalls.filter((call) => call.startsWith(`POST ${WORKER}`))).toEqual([]);
    expect(await prisma.videoVoiceoverGeneration.count({ where: { userId: OTHER } })).toBe(0);
  });
});

describe("access", () => {
  it("treats another user's project as unavailable in every project tool", async () => {
    const video = await createVideo(owner, "tm-private");
    fetchCalls.length = 0;
    const attempts: [string, Record<string, unknown>][] = [
      ["get_photo_video", {}],
      ["show_photo_video_editor", {}],
      ["update_photo_video", { expectedRevision: 0, settings: { title: "Taken" } }],
      ["save_photo_video_editor", { expectedRevision: 0, project: video.project }],
      ["render_photo_video", { expectedRevision: 0 }],
      ["read_photo_video_asset", { assetId: "photo-1", offset: 0 }],
      ["prepare_photo_video_depth", { assetId: "photo-1" }],
      ["prepare_photo_video_upload", { file: { download_url: TRACK, file_id: "f" } }],
      ["generate_photo_video_voiceover", { speech: { text: "Hi", voice: "coral" } }],
    ];
    for (const [name, args] of attempts) {
      const result = await mcp(other).raw(name, { videoId: video.id, ...args });
      expect([name, result.isError, errorText(result).split("\n")[0]]).toEqual([name, true, GONE]);
    }
    expect(await prisma.photoVideoProject.findUniqueOrThrow({ where: { id: video.id } })).toMatchObject({
      revision: 0,
      renderAttempts: 0,
      renderState: "draft",
    });
    expect(fetchCalls.filter((call) => !call.startsWith("GET " + WORKER))).toEqual([]);
  });

  it("refuses users without photo-video access when they call", async () => {
    // Without VIDEO_EDITOR the app-only descriptors stay listed for the catalog, but calls are refused.
    expect(await toolNames(noAccess)).toContain("create_photo_video");
    const refused = await mcp(noAccess).raw("create_photo_video", { requestKey: "tm-none", photoUrls: PHOTOS });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toBeUndefined();
    expect(await project(NO_ACCESS)).toEqual([]);
    expect(fetchCalls).toEqual([]);
  });

  it("checks the feature and the deployment switch on every call", async () => {
    const video = await createVideo(owner, "tm-revoked");
    await prisma.userFeature.deleteMany({ where: { userId: OWNER, feature: "VIDEO_EDITOR" } });
    try {
      const result = await mcp(owner).raw("get_photo_video", { videoId: video.id });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
    } finally {
      await prisma.userFeature.create({ data: { userId: OWNER, feature: "VIDEO_EDITOR" } });
    }
    process.env.PHOTO_VIDEO_ENABLED = "false";
    try {
      expect(await toolNames(owner)).not.toContain("create_photo_video");
      const result = await mcp(other).raw("get_photo_video", { videoId: video.id });
      expect(result.protocolError?.message).toBe("Tool get_photo_video not found");
    } finally {
      process.env.PHOTO_VIDEO_ENABLED = "true";
    }
    expect(await mcp(owner).call("get_photo_video", { videoId: video.id })).toMatchObject({ id: video.id });
  });

  it("lets a video-only user without a plan use photo-video tools but not post", async () => {
    const tools = await toolNames(videoOnly);
    expect(tools).toEqual(expect.arrayContaining(["create_photo_video", "render_photo_video", "get_photo_video"]));
    expect(tools).not.toContain("create_post");
    expect(tools).not.toContain("list_accounts");

    const video = await createVideo(videoOnly, "tm-video-only");
    const queued = await mcp(videoOnly).call<Video>("render_photo_video", { videoId: video.id, expectedRevision: 0 });
    expect(queued.status).toBe("queued");
    const posting = await mcp(videoOnly).raw("create_post", { message: "Hi", accountIds: [], postingMode: "draft" });
    expect(posting.protocolError?.message).toBe("Tool create_post not found");
    expect(await prisma.post.count({ where: { userId: VIDEO_ONLY } })).toBe(0);

    // The exception needs posts:write; a read-only token from the same user is refused as unpaid.
    const reader = await mintMcpToken(VIDEO_ONLY, "posts:read");
    const response = await mcpRoute(modernRequest("tools/list", {}, reader));
    expect(response.status).toBe(402);
  });
});

it("only returns owned, attached draft bytes to the editor widget", async () => {
  const url = `${STORAGE}/uploads/${OWNER}/preview.png`;
  objects.set(url, { bytes: png, type: "image/png" });
  const client = mcp(owner);
  const started = await client.call<{ sessionId: string; revision: number; content: Record<string, unknown> }>(
    "start_post_editor_session",
    {},
  );
  const input = { sessionId: started.sessionId, url, offset: 0 };
  const unattached = await client.raw("read_post_video_photo", input);
  expect(unattached.isError).toBe(true);
  expect(fetchCalls).toEqual([]);
  await client.call("update_post_editor_session", {
    sessionId: started.sessionId,
    expectedRevision: started.revision,
    content: {
      ...started.content,
      media: [{ id: "file", type: "image", url, filename: "preview.png", size: png.length }],
    },
  });
  const result = await client.raw("read_post_video_photo", input);
  expect(appMeta(result)).toEqual({ type: "image/png", base64: png.toString("base64"), next: null });
  expect(result.structuredContent).toMatchObject({ ready: true });
  expect(result.structuredContent).not.toHaveProperty("base64");
  expect(fetchCalls).toEqual([`GET ${url}`]);
});

it("limits widget links to owned images across account overrides", () => {
  const owned = `${STORAGE}/uploads/${OWNER}/override.png`;
  const image = (url: string) => ({
    id: url.split("/").at(-1),
    type: "image",
    url,
    filename: "photo.png",
    size: png.length,
  });
  const content = editorContentSchema.parse({
    message: "",
    accountIds: ["x"],
    accountOverrides: {
      x: { media: [image(owned), image(`${STORAGE}/uploads/${OTHER}/private.png`), image(PHOTOS[0])] },
    },
  });
  const result = draftVideoMeta(OWNER, { sessionId: "36eb779b-a2f4-4bd3-8484-ff040e2779e3", revision: 1, content });
  expect(result?.draftVideoPhotos.map((item) => item.url)).toEqual([owned]);
});

it("loads session-bound photos and depth with the installed editor's post scopes only", async () => {
  const client = mcp(owner);
  const started = await client.call<{ sessionId: string; revision: number; content: Record<string, unknown> }>(
    "start_post_editor_session",
    {},
  );
  const { sessionId } = started;
  const url = `${STORAGE}/uploads/${OWNER}/one.png`;
  objects.set(url, { bytes: png, type: "image/png" });
  const media = [url, `${STORAGE}/uploads/${OWNER}/two.png`].map((src, i) => ({
    id: "photo-" + i,
    type: "image",
    url: src,
    filename: i + ".png",
    size: png.length,
  }));
  const updated = await client.call<{ revision: number }>("update_post_editor_session", {
    sessionId,
    expectedRevision: started.revision,
    content: { ...started.content, media },
  });
  const result = await client.raw("read_post_editor_session", { sessionId });
  const links = appMeta(result).draftVideoPhotos as { url: string; photo: string; depth: string }[];
  expect(links.map((link) => link.url)).toEqual(media.map((item) => item.url));
  expect(JSON.stringify([result.content, result.structuredContent])).not.toContain("/mcp-ui/draft-photo");
  const read = (link: string) => draftPhoto(new Request(link));
  const invalid = new URL(links[0].photo);
  invalid.searchParams.set("index", "1");
  await expect(read(invalid.href)).resolves.toHaveProperty("status", 404);
  expect(fetchCalls).toEqual([]);
  const photo = await read(links[0].photo);
  expect(photo.headers.get("cache-control")).toContain("no-store");
  expect(photo.headers.get("access-control-allow-origin")).toBe("*");
  expect(Buffer.from(await photo.arrayBuffer())).toEqual(png);
  const depth = await read(links[0].depth);
  expect(Buffer.from(await depth.arrayBuffer())).toEqual(png);
  expect(fetchCalls).toEqual([`GET ${url}`, `GET ${url}`, `POST ${WORKER}/v1/depth`]);
  const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
  try {
    await expect(read(links[0].photo)).resolves.toHaveProperty("status", 404);
  } finally {
    clock.mockRestore();
  }
  await client.call("update_post_editor_session", {
    sessionId,
    expectedRevision: updated.revision,
    content: started.content,
  });
  await expect(read(links[0].depth)).resolves.toHaveProperty("status", 404);
  expect(appMeta(await client.raw("read_post_editor_session", { sessionId }))).not.toHaveProperty("draftVideoPhotos");
});

it("permits one MP4 per editor write and never issues upload tickets from reads", async () => {
  const client = mcp(owner);
  const started = await client.call<{ sessionId: string; revision: number; content: Record<string, unknown> }>(
    "start_post_editor_session",
    {},
  );
  const { sessionId } = started;
  const media = ["first", "second"].map((id) => ({
    id,
    type: "image",
    url: `${STORAGE}/uploads/${OWNER}/${id}.png`,
    filename: id + ".png",
    size: png.length,
  }));
  const input = { sessionId, expectedRevision: started.revision, content: { ...started.content, media } };
  const update = await client.raw("update_post_editor_session", input);
  const upload = appMeta(update).draftVideoUpload as string;
  expect(upload).toContain("/mcp-ui/draft-video?");
  expect(JSON.stringify([update.content, update.structuredContent])).not.toContain("draftVideoUpload");
  expect(appMeta(await client.raw("read_post_editor_session", { sessionId }))).not.toHaveProperty("draftVideoUpload");
  const reader = mcp(await mintMcpToken(OWNER, "accounts:read posts:read"));
  const refused = await reader.raw("update_post_editor_session", { ...input, expectedRevision: started.revision + 1 });
  expect(appMeta(refused)).not.toHaveProperty("draftVideoUpload");
  expect(videoOptions().headers.get("access-control-allow-methods")).toContain("POST");
  const send = (url: string, body: Buffer) =>
    saveMp4(new Request(url, { method: "POST", headers: { "content-type": "video/mp4" }, body: new Uint8Array(body) }));
  await expect(send(upload + "x", MP4)).resolves.toHaveProperty("status", 400);
  await expect(send(upload, png)).resolves.toHaveProperty("status", 400);
  const saved = await send(upload, MP4);
  expect(saved.status).toBe(200);
  const { url } = await saved.json();
  expect(objects.get(url)).toEqual({ bytes: MP4, type: "video/mp4" });
  await expect(send(upload, MP4)).resolves.toHaveProperty("status", 400);
  const next = await client.raw("update_post_editor_session", { ...input, expectedRevision: started.revision + 1 });
  await client.call("update_post_editor_session", {
    sessionId,
    expectedRevision: started.revision + 2,
    content: started.content,
  });
  await expect(send(appMeta(next).draftVideoUpload as string, MP4)).resolves.toHaveProperty("status", 400);
});

describe("prepare_post_video_depth", () => {
  const draftPhoto = `${STORAGE}/uploads/${OWNER}/draft.jpg`;

  it("fetches the user's own draft photo and returns the worker's depth map", async () => {
    objects.set(draftPhoto, { bytes: png, type: "image/png" });
    const result = await mcp(owner).raw("prepare_post_video_depth", { url: draftPhoto });
    expect(appMeta(result)).toEqual({ depthPng: png.toString("base64") });
    expect(fetchCalls).toEqual([`GET ${draftPhoto}`, `POST ${WORKER}/v1/depth`]);
  });

  it("refuses URLs outside the user's storage without fetching them", async () => {
    const foreign = [
      `${STORAGE}/uploads/${OTHER}/draft.jpg`,
      `${STORAGE}/uploads/${OWNER}/../${OTHER}/draft.jpg`,
      `${STORAGE}/elsewhere/${OWNER}/draft.jpg`,
      `https://media.example.invalid.attacker.example/uploads/${OWNER}/draft.jpg`,
      "http://169.254.169.254/latest/meta-data",
    ];
    for (const url of foreign) objects.set(url, { bytes: png, type: "image/png" });
    for (const url of foreign) {
      const result = await mcp(owner).raw("prepare_post_video_depth", { url });
      expect([url, result.isError]).toEqual([url, true]);
    }
    expect(fetchCalls).toEqual([]);
  });
});
