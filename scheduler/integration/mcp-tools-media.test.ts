jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());
// The pilot is an allowlisted email digest. Admit verified tm- fixtures instead.
jest.mock("@/lib/partner/protocol", () => ({
  ...jest.requireActual("@/lib/partner/protocol"),
  pilot: (user?: { email: string; emailVerified: boolean } | null) =>
    !!user?.emailVerified && user.email.startsWith("tm-"),
}));

import { randomUUID } from "node:crypto";

import { post as sdkPost } from "@simple-post/sdk";

import { open, seal } from "@/lib/partner/local";
import { prisma } from "@/lib/prisma";
import { apiKeyRecord, generateApiKey } from "@/lib/security/api-keys";
import { createWorkspace } from "@/lib/workspaces/access";

import { connectAccount, createUser, errorText, futureAt, mcp, mintMcpToken, removeUsers } from "./support/harness";
import {
  STORAGE,
  albumOf,
  installMediaFakes,
  objects,
  partnerAccount,
  partnerKeyCalls,
  rpcCalls,
  seedAlbum,
  textJson,
} from "./support/media";

import type { Feature } from "@prisma/client";

const OWNER = "tm-media-owner";
const OTHER = "tm-media-other";
const TEAM = "tm-media-team";
const PLAIN = "tm-media-plain";
const USERS = [OWNER, OTHER, TEAM, PLAIN];
const MEDIA_SCOPE = "posts:read posts:write media:read media:write";
const workspaceSubjects: string[] = [];
let restore: () => void;

type Album = { id: string; version: number; sections: { id: string; title: string }[] };
type Listing = { albums: Album[]; items: { id: string; status: string }[]; total: number; nextOffset: number | null };
type Series = { id: string; revision: number; albumId: string; days: { day: number; assetIds: string[] }[] };

async function pilotUser(id: string, features: Feature[]) {
  await createUser(id, { features });
  await prisma.user.update({ where: { id }, data: { emailVerified: true } });
}
/** Calls a tool and parses its JSON text payload, failing on a tool error. */
async function call<T>(token: string, name: string, args: Record<string, unknown> = {}) {
  const result = await mcp(token).raw(name, args);
  if (result.isError) throw new Error(`${name} failed: ${errorText(result)}`);
  return textJson<T>(result);
}
async function toolNames(token: string) {
  const tools = await mcp(token).listTools();
  return tools.map((tool) => tool.name);
}
async function seriesIds(token: string, args: Record<string, unknown> = {}) {
  const list = await call<Series[]>(token, "list_post_series", args);
  return list.map((s) => s.id);
}
const ownedUploads = (userId: string) =>
  [...objects.keys()].filter((url) => url.startsWith(`${STORAGE}/uploads/${userId}/`));

beforeAll(async () => {
  restore = await installMediaFakes();
  await removeUsers(USERS);
  await pilotUser(OWNER, ["MEDIA"]);
  await pilotUser(OTHER, ["MEDIA", "TEAM_WORKSPACES"]);
  await pilotUser(TEAM, ["MEDIA", "TEAM_WORKSPACES"]);
  await createUser(PLAIN, { features: ["MEDIA"] }); // Unverified email: outside the pilot.
});
beforeEach(() => {
  rpcCalls.length = 0;
  partnerKeyCalls.length = 0;
});
afterAll(async () => {
  await prisma.workspaceLibrary.deleteMany({ where: { subject: { in: workspaceSubjects } } });
  await prisma.storageDeletion.deleteMany({ where: { userId: { in: USERS } } });
  await removeUsers(USERS);
  restore();
  await prisma.$disconnect();
});

describe("gating", () => {
  it("offers media tools only to pilot users with the MEDIA feature, configured storage and media:read", async () => {
    const full = await mintMcpToken(OWNER, MEDIA_SCOPE);
    expect(await toolNames(full)).toEqual(
      expect.arrayContaining(["list_media", "organize_media", "attach_library_media", "create_post_series"]),
    );
    expect(await toolNames(await mintMcpToken(OWNER, "posts:read posts:write"))).not.toContain("list_media");
    expect(await toolNames(await mintMcpToken(PLAIN, MEDIA_SCOPE))).not.toContain("list_media");

    await prisma.userFeature.deleteMany({ where: { userId: OWNER, feature: "MEDIA" } });
    try {
      expect(await toolNames(full)).not.toContain("list_media");
    } finally {
      await prisma.userFeature.create({ data: { userId: OWNER, feature: "MEDIA" } });
    }

    const secret = process.env.POST_MEDIA_SECRET;
    process.env.POST_MEDIA_SECRET = "too-short";
    try {
      expect(await toolNames(full)).not.toContain("list_media");
    } finally {
      process.env.POST_MEDIA_SECRET = secret;
    }
    expect(rpcCalls).toEqual([]);
  });

  // CURRENT BEHAVIOR (decision pending): a missing scope hides the tool, so the call fails as
  // "not found" instead of naming the media:write or posts:write scope the client should request.
  it("refuses library writes to a media:read token and leaves the library unchanged", async () => {
    const reader = await mintMcpToken(OWNER, "posts:read posts:write media:read");
    for (const [name, args] of [
      ["create_media_album", { title: "Nope", requestKey: "tm-read-only" }],
      [
        "prepare_library_upload",
        { file: { filename: "a.png", mimeType: "image/png", size: 10, requestKey: "tm-12345678" } },
      ],
      ["organize_media", { action: "rename", albumId: "any", version: 1, title: "x" }],
      ["apply_media_sort", { albumId: "any", jobId: "any", version: 1 }],
    ] as const) {
      const result = await mcp(reader).raw(name, args);
      expect(result.protocolError?.message).toBe(`Tool ${name} not found`);
    }
    expect(await call<Listing>(reader, "list_media")).toMatchObject({ total: 0 });
    expect(rpcCalls.map((c) => c.action)).toEqual(["list"]);
  });

  it("requires posts:write for attach_library_media, which only copies into post storage", async () => {
    const noPosts = await mintMcpToken(OWNER, "posts:read media:read media:write");
    const result = await mcp(noPosts).raw("attach_library_media", { assetIds: ["anything"] });
    expect(result.protocolError?.message).toBe("Tool attach_library_media not found");
    expect(rpcCalls).toEqual([]);
    expect(ownedUploads(OWNER)).toEqual([]);
  });

  it("rejects connected Simple Photo references before reaching the library", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const result = await mcp(token).raw("list_media", { albumId: "photo:connected-album" });
    expect(result.isError).toBe(true);
    expect(errorText(result)).toBe("Open SimplePost to edit connected albums.");
    expect(rpcCalls).toEqual([]);
  });
});

describe("upload and organise", () => {
  it("creates an album idempotently and uploads a file into it through prepare and complete", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const requestKey = "tm-album-" + randomUUID();
    const { album } = await call<{ album: Album }>(token, "create_media_album", { title: "Spring", requestKey });
    expect(await call(token, "create_media_album", { title: "Spring", requestKey })).toMatchObject({
      album: { id: album.id },
    });

    const file = { filename: "tulips.png", mimeType: "image/png", size: 2048, requestKey: "tm-upload-" + randomUUID() };
    const upload = await call<{ uploadId: string; url: string }>(token, "prepare_library_upload", {
      albumId: album.id,
      file,
    });
    expect(upload.url).toContain(upload.uploadId);
    const done = await call<{ asset: { id: string; status: string } }>(token, "complete_library_upload", {
      uploadId: upload.uploadId,
    });
    expect(done.asset.status).toBe("processing");

    const listing = await call<Listing>(token, "list_media", { albumId: album.id });
    expect(listing.items.map((item) => item.id)).toEqual([done.asset.id]);
    // Every request is signed for the caller's own library at the caller's billing tier.
    expect(new Set(rpcCalls.map((c) => `${c.subject}/${c.tier}`))).toEqual(new Set([`${OWNER}/trial`]));
    const user = await prisma.user.findUniqueOrThrow({ where: { id: OWNER } });
    expect(user.mediaOwnerId).toMatch(/^post_[0-9a-f]{40}$/);
  });

  it("pages list_media by 100 files and filters by album and asset IDs", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const album = seedAlbum(
      OWNER,
      "Archive",
      Array.from({ length: 105 }, (_, i) => ({ name: `archive-${i}.png` })),
    );
    const ids = album.sections[0].assetIds;
    const first = await call<Listing>(token, "list_media", { albumId: album.id });
    expect(first).toMatchObject({ total: 105, nextOffset: 100 });
    expect(first.items).toHaveLength(100);
    const second = await call<Listing>(token, "list_media", { albumId: album.id, offset: 100 });
    expect(second.items.map((item) => item.id)).toEqual(ids.slice(100));
    expect(second.nextOffset).toBeNull();
    const picked = await call<Listing>(token, "list_media", { assetIds: [ids[3], ids[7]] });
    expect(picked.items.map((item) => item.id)).toEqual([ids[3], ids[7]]);
  });

  it("moves files between albums at their listed versions and rejects a stale version", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const source = seedAlbum(OWNER, "Inbox", [{ name: "a.png" }, { name: "b.png" }]);
    const target = seedAlbum(OWNER, "Keepers", []);
    const [a, b] = source.sections[0].assetIds;
    const stale = await mcp(token).raw("organize_media", {
      action: "file",
      albumId: target.id,
      version: target.version + 5,
      assetIds: [a],
    });
    expect(stale.isError).toBe(true);
    expect(errorText(stale)).toBe("The album changed. Refresh and try again.");

    const moved = await call<{ version: number }>(token, "organize_media", {
      action: "file",
      albumId: target.id,
      version: 1,
      assetIds: [a],
      from: source.id,
      fromVersion: 1,
    });
    expect(moved.version).toBe(2);
    expect(albumOf(OWNER, target.id)!.sections[0].assetIds).toEqual([a]);
    expect(albumOf(OWNER, source.id)!.sections[0].assetIds).toEqual([b]);
    const action = rpcCalls.at(-1)!;
    expect(action).toMatchObject({ subject: OWNER, action: "file" });
  });

  it("suggests, previews, applies and undoes a sort at the album's current version", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const album = seedAlbum(
      OWNER,
      "Trip",
      ["1", "2", "3", "4"].map((n) => ({ name: `${n}.png` })),
    );
    const original = album.sections.map((s) => s.id);
    const { jobId } = await call<{ jobId: string }>(token, "suggest_media_sort", {
      albumId: album.id,
      prompt: "Split by day",
    });
    const preview = await call<{ status: string; sections: { title: string }[] }>(token, "preview_media_sort", {
      albumId: album.id,
      jobId,
    });
    expect(preview).toMatchObject({ status: "ready", sections: [{ title: "First half" }, { title: "Second half" }] });
    expect(albumOf(OWNER, album.id)!.sections.map((s) => s.id)).toEqual(original);

    const stale = await mcp(token).raw("apply_media_sort", { albumId: album.id, jobId, version: 0 });
    expect(errorText(stale)).toBe("The album changed. Refresh and try again.");
    const applied = await call<{ version: number }>(token, "apply_media_sort", {
      albumId: album.id,
      jobId,
      version: 1,
    });
    expect(albumOf(OWNER, album.id)!.sections.map((s) => s.title)).toEqual(["First half", "Second half"]);

    await call(token, "undo_media_sort", { albumId: album.id, version: applied.version });
    expect(albumOf(OWNER, album.id)!.sections.map((s) => s.id)).toEqual(original);
    expect(rpcCalls.map((c) => c.action)).toEqual(["sort", "preview", "apply", "apply", "undo"]);
  });

  it("attaches library files to a draft by copying them into the user's storage without publishing", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    await connectAccount(OWNER, "tm-media-owner-x", "x");
    const album = seedAlbum(OWNER, "Launch", [{ name: "hero.png" }, { name: "detail.png" }]);
    const [hero, detail] = album.sections[0].assetIds;
    const { media } = await call<{ media: { id: string; url: string; type: string }[] }>(
      token,
      "attach_library_media",
      { assetIds: [hero] },
    );
    expect(media).toEqual([
      expect.objectContaining({ type: "image", url: expect.stringContaining(`${STORAGE}/uploads/${OWNER}/`) }),
    ]);

    const draft = await mcp(token).call<{ post: { id: string } }>("create_post", {
      message: "Launch day",
      accountIds: ["tm-media-owner-x"],
      postingMode: "draft",
      media,
    });
    // create_post can also take library IDs directly.
    const direct = await mcp(token).call<{ post: { id: string } }>("create_post", {
      message: "Detail shot",
      accountIds: ["tm-media-owner-x"],
      postingMode: "draft",
      libraryAssetIds: [detail],
    });
    const posts = await prisma.post.findMany({
      where: { id: { in: [draft.post.id, direct.post.id] } },
      include: { media: true },
      orderBy: { createdAt: "asc" },
    });
    expect(posts.map((p) => [p.status, p.media.map((m) => m.url)])).toEqual([
      ["draft", [media[0].url]],
      ["draft", [expect.stringContaining(`${STORAGE}/uploads/${OWNER}/`)]],
    ]);
    const sources = await prisma.mediaSource.findMany({ where: { userId: OWNER }, select: { assetId: true } });
    expect(sources.map((s) => s.assetId).sort()).toEqual([hero, detail].sort());
    expect(rpcCalls.filter((c) => c.action === "export")).toEqual([
      expect.objectContaining({ subject: OWNER }),
      expect.objectContaining({ subject: OWNER }),
    ]);
    expect(sdkPost).not.toHaveBeenCalled();
  });
});

describe("isolation", () => {
  it("does not find another user's albums or files and copies nothing from them", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const foreign = seedAlbum(OTHER, "Private", [{ name: "secret.png" }]);
    const [secret] = foreign.sections[0].assetIds;
    const own = seedAlbum(OWNER, "Mine", []);
    const before = ownedUploads(OWNER).length;
    const attempts: [string, Record<string, unknown>, string][] = [
      ["list_media", { albumId: foreign.id }, "Album not found."],
      ["list_media", { assetIds: [secret] }, "Media not found."],
      ["organize_media", { action: "file", albumId: own.id, version: 1, assetIds: [secret] }, "Media not found."],
      ["organize_media", { action: "rename", albumId: foreign.id, version: 1, title: "Mine now" }, "Album not found."],
      ["suggest_media_sort", { albumId: foreign.id, prompt: "sort" }, "Album not found."],
      ["attach_library_media", { assetIds: [secret] }, "Media not found."],
    ];
    for (const [name, args, message] of attempts) {
      const result = await mcp(token).raw(name, args);
      expect([name, result.isError, errorText(result)]).toEqual([name, true, message]);
    }
    expect(new Set(rpcCalls.map((c) => c.subject))).toEqual(new Set([OWNER]));
    expect(albumOf(OTHER, foreign.id)).toMatchObject({ name: "Private", version: 1 });
    expect(ownedUploads(OWNER)).toHaveLength(before);
  });
});

describe("post series", () => {
  const photos = [
    "beach sunrise",
    "beach towels",
    "market stall",
    "harbour boats",
    "beach volleyball",
    "old town",
    "night market",
    "ferry deck",
    "lighthouse",
    "street food",
  ].map((description, i) => ({ name: `trip-${i}.png`, description }));

  it("creates a seeded personal draft, lists it and never schedules", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const album = seedAlbum(OWNER, "Lisbon", photos);
    const created = await call<Series>(token, "create_post_series", {
      albumId: album.id,
      name: "Lisbon week",
      first: futureAt(3),
      zone: "Europe/Lisbon",
    });
    expect(created).toMatchObject({ revision: 1, albumId: album.id });
    expect(created.days.map((d) => d.assetIds)).toEqual(
      [0, 3, 6].map((i) => album.sections[0].assetIds.slice(i, i + 3)),
    );
    const listed = await call<Series[]>(token, "list_post_series");
    expect(listed.map((s) => s.id)).toContain(created.id);
    expect(await prisma.seriesAlbum.findUnique({ where: { albumId: created.id } })).toMatchObject({
      userId: OWNER,
      workspaceId: null,
    });
    expect(await prisma.mediaSeries.count({ where: { userId: OWNER } })).toBe(0);
    expect(await prisma.post.count({ where: { userId: OWNER, status: "scheduled" } })).toBe(0);
  });

  it("changes days at the current revision and rejects stale revisions, missing days and outside photos", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const album = seedAlbum(OWNER, "Porto", photos);
    const ids = album.sections[0].assetIds;
    const outside = seedAlbum(OTHER, "Elsewhere", [{ name: "x.png" }]).sections[0].assetIds[0];
    const series = await call<Series>(token, "create_post_series", {
      albumId: album.id,
      name: "Porto",
      first: futureAt(4),
      zone: "UTC",
      groups: [[ids[0]], [ids[1]]],
    });
    const changed = await call<Series>(token, "set_series_days", {
      id: series.id,
      revision: series.revision,
      changes: [
        { day: 1, assetIds: [ids[1], ids[9]] },
        { day: 2, assetIds: [] },
      ],
    });
    expect(changed).toMatchObject({ revision: series.revision + 1 });
    expect(changed.days.map((d) => d.assetIds)).toEqual([[ids[1], ids[9]], []]);

    const refusals: [Record<string, unknown>, string][] = [
      [
        { revision: series.revision, changes: [{ day: 1, assetIds: [] }] },
        "The series changed. Reopen it before making more changes.",
      ],
      [{ revision: changed.revision, changes: [{ day: 5, assetIds: [] }] }, "Choose an existing day."],
      [
        { revision: changed.revision, changes: [{ day: 1, assetIds: [outside] }] },
        "Choose visible, ready photos from this album.",
      ],
    ];
    for (const [args, message] of refusals) {
      const result = await mcp(token).raw("set_series_days", { id: series.id, ...args });
      expect(errorText(result)).toBe(message);
    }
    const [saved] = await call<Series[]>(token, "list_post_series").then((list) =>
      list.filter((s) => s.id === series.id),
    );
    expect(saved).toMatchObject({ revision: changed.revision, days: changed.days });
  });

  it("browses a series' album photos with sections and an optional query", async () => {
    const token = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const album = seedAlbum(OWNER, "Algarve", photos);
    const ids = album.sections[0].assetIds;
    const series = await call<Series>(token, "create_post_series", {
      albumId: album.id,
      name: "Algarve",
      first: futureAt(5),
      zone: "UTC",
    });
    const all = await call<{ total: number; photos: { id: string; description: string; sections: string[] }[] }>(
      token,
      "browse_series_photos",
      { id: series.id },
    );
    expect(all.total).toBe(10);
    expect(all.photos[0]).toEqual({ id: ids[0], description: "beach sunrise", sections: ["Photos"] });
    const beach = await call<{ total: number; photos: { id: string }[] }>(token, "browse_series_photos", {
      id: series.id,
      query: "beach",
    });
    expect(beach.photos.map((p) => p.id)).toEqual([ids[0], ids[1], ids[4]]);
  });

  it("keeps one user's series invisible and unchangeable to another user", async () => {
    const ownerToken = await mintMcpToken(OWNER, MEDIA_SCOPE);
    const otherToken = await mintMcpToken(OTHER, MEDIA_SCOPE);
    const album = seedAlbum(OWNER, "Madeira", photos);
    const series = await call<Series>(ownerToken, "create_post_series", {
      albumId: album.id,
      name: "Madeira",
      first: futureAt(6),
      zone: "UTC",
    });
    expect(await seriesIds(otherToken)).not.toContain(series.id);
    for (const [name, args] of [
      ["browse_series_photos", { id: series.id }],
      ["set_series_days", { id: series.id, revision: series.revision, changes: [{ day: 1, assetIds: [] }] }],
    ] as const) {
      const result = await mcp(otherToken).raw(name, args);
      expect(errorText(result)).toBe("The series changed. Reopen it before making more changes.");
    }
    expect(await prisma.seriesAlbum.findUnique({ where: { albumId: series.id } })).toMatchObject({ revision: 1 });
  });

  it("uses the workspace library for team series only with TEAM_WORKSPACES and edit membership", async () => {
    const actor = { id: TEAM, name: TEAM, email: `${TEAM}@example.invalid`, emailVerified: true };
    const { id: workspaceId } = await createWorkspace(actor, { name: "Studio", icon: "S", description: "" });
    const subject = "workspace:" + workspaceId;
    workspaceSubjects.push(subject);
    const album = seedAlbum(subject, "Team shoot", photos);
    const teamToken = await mintMcpToken(TEAM, MEDIA_SCOPE);
    const args = { workspaceId, albumId: album.id, name: "Studio week", first: futureAt(7), zone: "UTC" };

    const series = await call<Series>(teamToken, "create_post_series", args);
    expect(await prisma.seriesAlbum.findUnique({ where: { albumId: series.id } })).toMatchObject({
      userId: null,
      workspaceId,
    });
    expect(await seriesIds(teamToken, { workspaceId })).toEqual([series.id]);
    expect(await seriesIds(teamToken)).not.toContain(series.id);
    expect(new Set(rpcCalls.map((c) => c.subject))).toEqual(new Set([subject]));
    expect(await prisma.workspaceLibrary.findUnique({ where: { subject } })).toMatchObject({ workspaceId });

    rpcCalls.length = 0;
    // Without TEAM_WORKSPACES the tool refuses a workspace ID. A non-member is refused by membership.
    const ownerResult = await mcp(await mintMcpToken(OWNER, MEDIA_SCOPE)).raw("list_post_series", { workspaceId });
    expect(errorText(ownerResult)).toBe("Workspace unavailable.");
    const outsider = await mcp(await mintMcpToken(OTHER, MEDIA_SCOPE)).raw("create_post_series", args);
    expect(outsider.isError).toBe(true);
    expect(rpcCalls).toEqual([]);
    expect(await prisma.seriesAlbum.count({ where: { workspaceId } })).toBe(1);
  });
});

describe("Simple Photo partner tools", () => {
  const remoteKey = "sph_api_" + "k".repeat(43);

  async function connect(userId: string) {
    const issued = await prisma.apiKey.create({ data: apiKeyRecord(userId, "Simple Photo", generateApiKey()) });
    return prisma.partnerConnection.create({
      data: {
        id: randomUUID(),
        userId,
        partner: "simplephoto",
        peerUserId: "peer-" + userId,
        peerEmail: "peer@example.invalid",
        phase: "active",
        expiresAt: new Date(Date.now() + 86_400_000),
        issuedKeyId: issued.id,
        remoteKey: seal(remoteKey),
      },
    });
  }

  it("are offered to pilot users with posts:write only", async () => {
    expect(await toolNames(await mintMcpToken(OWNER, "posts:read posts:write"))).toEqual(
      expect.arrayContaining(["simple_photo_connection", "browse_simple_photo", "import_simple_photo"]),
    );
    expect(await toolNames(await mintMcpToken(OWNER, "posts:read"))).not.toContain("simple_photo_connection");
    expect(await toolNames(await mintMcpToken(PLAIN, "posts:read posts:write"))).not.toContain(
      "simple_photo_connection",
    );
  });

  it("report a missing connection and refuse to browse or import without calling Simple Photo", async () => {
    const token = await mintMcpToken(OTHER, "posts:read posts:write");
    expect(await call(token, "simple_photo_connection")).toEqual({
      connected: false,
      url: expect.stringMatching(/\/partner-connection$/),
    });
    for (const [name, args] of [
      ["browse_simple_photo", { kind: "assets" }],
      ["import_simple_photo", { id: "photo-1" }],
    ] as const) {
      const result = await mcp(token).raw(name, args);
      expect(errorText(result)).toMatch(
        /^Simple Photo is unavailable\. Check your connection at .+\/partner-connection\.$/,
      );
    }
    expect(partnerKeyCalls).toEqual([]);
  });

  it("browse with the connection key and import a photo into the user's own storage", async () => {
    const connection = await connect(OWNER);
    expect(open(connection.remoteKey!)).toBe(remoteKey);
    partnerAccount(remoteKey, {
      assets: [
        { id: "sp-1", filename: "canal.png" },
        { id: "sp-2", filename: "bridge.png" },
      ],
      galleries: [{ id: "g-1", title: "Amsterdam" }],
    });
    const token = await mintMcpToken(OWNER, "posts:read posts:write");
    expect(await call(token, "simple_photo_connection")).toMatchObject({ connected: true });
    expect(await call(token, "browse_simple_photo", { kind: "assets", q: "canal" })).toEqual({
      items: [{ id: "sp-1", filename: "canal.png" }],
      total: 1,
    });
    expect(await call(token, "browse_simple_photo", { kind: "galleries" })).toEqual({
      items: [{ id: "g-1", title: "Amsterdam" }],
    });
    const imported = await call<{ url: string; type: string; filename: string }>(token, "import_simple_photo", {
      id: "sp-2",
    });
    expect(imported).toMatchObject({ type: "image", url: expect.stringContaining(`${STORAGE}/uploads/${OWNER}/`) });
    expect(objects.get(imported.url)?.type).toBe("image/png");
    expect(
      await prisma.storageDeletion.count({ where: { userId: OWNER, key: { startsWith: `uploads/${OWNER}/` } } }),
    ).toBeGreaterThan(0);

    const missing = await mcp(token).raw("import_simple_photo", { id: "not-in-account" });
    expect(missing.isError).toBe(true);
    expect(new Set(partnerKeyCalls)).toEqual(new Set([remoteKey]));
  });

  it("treat a revoked issued key as disconnected", async () => {
    const connection = await connect(TEAM);
    await prisma.apiKey.update({ where: { id: connection.issuedKeyId! }, data: { revokedAt: new Date() } });
    const token = await mintMcpToken(TEAM, "posts:read posts:write");
    expect(await call(token, "simple_photo_connection")).toMatchObject({ connected: false });
    expect(await mcp(token).raw("browse_simple_photo", { kind: "assets" })).toMatchObject({ isError: true });
    expect(partnerKeyCalls).toEqual([]);
  });
});
