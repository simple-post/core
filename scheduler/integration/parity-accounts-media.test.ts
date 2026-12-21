jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
// Media inspection downloads the file; skip it so scheduling a library photo stays offline.
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("./support/mocks").sdkModule(),
  hydrateRemoteMediaSizesForAccounts: async () => [],
  validatePostReadiness: async () => [],
}));
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());
// Media is a pilot feature keyed to one hashed email. Admit this file's fixture users instead.
jest.mock("@/lib/partner/protocol", () => ({
  ...jest.requireActual("@/lib/partner/protocol"),
  pilot: (user?: { email?: string; emailVerified?: boolean } | null) =>
    !!user?.emailVerified && !!user.email?.startsWith("pl-media"),
}));
// Importing library media copies it into post storage. Return an owned storage URL instead.
jest.mock("@/lib/partner/library", () => ({
  ...jest.requireActual("@/lib/partner/library"),
  copyMedia: async (userId: string, media: { url: string; filename?: string }[]) =>
    media.map((file) => ({
      ...file,
      url: `https://storage.example.invalid/uploads/${userId}/${file.filename ?? "file.jpg"}`,
    })),
}));

import { randomUUID } from "node:crypto";

import { ownOrigin } from "@/lib/partner/local";
import { prisma } from "@/lib/prisma";

import {
  connectAccount,
  createUser,
  FULL_SCOPE,
  futureAt,
  mcp,
  mintMcpToken,
  removeUsers,
  web,
} from "./support/harness";

const ACCOUNTS = "pl-accounts";
const MEDIA = "pl-media-library";
const USERS = [ACCOUNTS, MEDIA];
const PEER = "https://photo.example.invalid";

const tokens: Record<string, string> = {};
const client = (userId: string) => mcp(tokens[userId]);

// ---------------------------------------------------------------------------
// In-memory Simple Photo media service behind the signed /api/post-media RPC.
// ---------------------------------------------------------------------------

type PeerAlbum = { id: string; name: string; version: number; unsorted: boolean; sections: { id: string }[] };
type PeerItem = {
  id: string;
  name: string;
  mimeType: string;
  status: string;
  memberships: { albumId: string; sectionId: string; order: number }[];
};
type Rpc = { subject: string; tier: string; input: Record<string, unknown> };

const peer = {
  albums: new Map<string, PeerAlbum>(),
  items: new Map<string, PeerItem>(),
  uploads: new Map<string, { filename: string; mimeType: string; albumId?: string }>(),
  calls: [] as Rpc[],
  reset() {
    this.albums.clear();
    this.items.clear();
    this.uploads.clear();
    this.calls = [];
  },
};

class PeerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function album(id: unknown, version?: unknown) {
  const found = peer.albums.get(String(id));
  if (!found) throw new PeerError("Album not found.", 404);
  if (version !== undefined && version !== found.version) throw new PeerError("The album changed.", 409);
  return found;
}

function handle({ input }: Rpc): unknown {
  switch (input.action) {
    case "list": {
      const items = [...peer.items.values()].filter(
        (item) =>
          (!input.albumId || item.memberships.some((m) => m.albumId === input.albumId)) &&
          (!input.assetIds || (input.assetIds as string[]).includes(item.id)),
      );
      return {
        items: items.map((item) => ({ ...item, url: `${PEER}/originals/${item.id}`, thumbnailUrl: null })),
        albums: [...peer.albums.values()],
        total: items.length,
        consent: null,
        storageBytes: 0,
        storageMiB: 0,
        waiting: 0,
        ai: { monthlyRemaining: 0, monthlyLimit: 0, configured: false },
      };
    }
    case "createAlbum": {
      const id = `album-${String(input.requestKey)}`;
      if (!peer.albums.has(id))
        peer.albums.set(id, { id, name: String(input.title), version: 1, unsorted: false, sections: [] });
      return peer.albums.get(id);
    }
    case "rename": {
      const target = album(input.albumId, input.version);
      Object.assign(target, { name: String(input.title), version: target.version + 1 });
      return target;
    }
    case "deleteAlbum": {
      album(input.albumId);
      peer.albums.delete(String(input.albumId));
      for (const item of peer.items.values())
        item.memberships = item.memberships.filter((m) => m.albumId !== input.albumId);
      return { ok: true };
    }
    case "file": {
      const target = album(input.albumId, input.version);
      const source = input.from ? album(input.from, input.fromVersion) : undefined;
      for (const assetId of input.assetIds as string[]) {
        const item = peer.items.get(assetId);
        if (!item) throw new PeerError("File not found.", 404);
        if (source) item.memberships = item.memberships.filter((m) => m.albumId !== source.id);
        item.memberships.push({ albumId: target.id, sectionId: String(input.sectionId ?? "main"), order: 0 });
      }
      target.version++;
      if (source) source.version++;
      return { ok: true };
    }
    case "prepare": {
      const file = input.file as { filename: string; mimeType: string; requestKey: string };
      const uploadId = `upload-${file.requestKey}`;
      peer.uploads.set(uploadId, { ...file, albumId: input.albumId as string | undefined });
      return { uploadId, url: `${PEER}/upload/${uploadId}`, received: false };
    }
    case "complete": {
      const upload = peer.uploads.get(String(input.uploadId));
      if (!upload) throw new PeerError("Upload not found.", 404);
      const assetId = `asset-${String(input.uploadId)}`;
      peer.items.set(assetId, {
        id: assetId,
        name: upload.filename,
        mimeType: upload.mimeType,
        status: "ready",
        memberships: upload.albumId ? [{ albumId: upload.albumId, sectionId: "main", order: 0 }] : [],
      });
      return { assetId };
    }
    case "export": {
      const item = peer.items.get(String(input.assetId));
      if (!item) throw new PeerError("File not found.", 404);
      return { id: item.id, type: "image", url: `${PEER}/originals/${item.id}`, filename: item.name, size: 1024 };
    }
    case "albumOrder": {
      const items = [...peer.items.values()].filter((item) =>
        item.memberships.some((m) => m.albumId === input.albumId),
      );
      return {
        sections: [{ id: "main", title: "Main", photos: items.map((item) => ({ id: item.id, key: item.id })) }],
      };
    }
    default: {
      throw new PeerError(`Unsupported action ${String(input.action)}`, 400);
    }
  }
}

async function fakeNetwork(request: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  const url = String(request instanceof Request ? request.url : request);
  if (url !== `${PEER}/api/post-media`) throw new Error(`Unexpected network call: ${url}`);
  const call = JSON.parse(String(init?.body)) as Rpc;
  peer.calls.push(call);
  try {
    return Response.json(handle(call));
  } catch (error) {
    if (!(error instanceof PeerError)) throw error;
    return Response.json({ error: error.message }, { status: error.status });
  }
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

/** The browser library client (`/api/media`) is same-origin only. */
async function webMedia<T = Record<string, unknown>>(input: Record<string, unknown>) {
  const response = await web(MEDIA).request<T>("POST", "/api/media", input, { origin: ownOrigin() });
  if (response.status !== 200) throw new Error(`/api/media ${String(input.action)}: ${JSON.stringify(response.body)}`);
  return response.body;
}

async function webSeries<T = Record<string, unknown>>(input: Record<string, unknown>) {
  const response = await web(MEDIA).request<T>("POST", "/api/media/series", input, { origin: ownOrigin() });
  if (response.status !== 200) throw new Error(`series ${String(input.action)}: ${JSON.stringify(response.body)}`);
  return response.body;
}

/** Media tools return JSON text rather than structured content. */
async function mediaTool<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) {
  const result = await client(MEDIA).raw(name, args);
  const text = (result.content ?? []).map((part) => part.text ?? "").join("");
  if (result.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text) as T;
}

type Shelf = { items: (PeerItem & { url: string })[]; albums: PeerAlbum[] };

async function webUpload(filename: string, albumId?: string, sourceUrl?: string) {
  const ticket = await webMedia<{ uploadId: string }>({
    action: "prepare",
    albumId,
    file: { filename, mimeType: "image/jpeg", size: 1024, requestKey: randomUUID() },
  });
  return webMedia<{ assetId: string }>({ action: "complete", uploadId: ticket.uploadId, sourceUrl });
}

async function mcpUpload(filename: string, albumId?: string) {
  const ticket = await mediaTool<{ uploadId: string }>("prepare_library_upload", {
    albumId,
    file: { filename, mimeType: "image/jpeg", size: 1024, requestKey: randomUUID() },
  });
  return mediaTool<{ assetId: string }>("complete_library_upload", { uploadId: ticket.uploadId });
}

async function mcpAlbum(id: string) {
  const { albums } = await mediaTool<Shelf>("list_media");
  return albums.find((entry) => entry.id === id);
}

async function mcpAlbumItems(albumId: string) {
  const { items } = await mediaTool<Shelf>("list_media", { albumId });
  return items.map((item) => item.id);
}

beforeAll(async () => {
  await removeUsers(USERS);
  process.env.POST_MEDIA_SECRET = "pl-media-secret-".padEnd(40, "x");
  process.env.PARTNER_APP_ORIGIN = PEER;
  process.env.S3_STORAGE_BASE_URL = "https://storage.example.invalid";
  jest.spyOn(global, "fetch").mockImplementation(fakeNetwork);

  await createUser(ACCOUNTS);
  await createUser(MEDIA, { features: ["MEDIA"] });
  await prisma.user.update({ where: { id: MEDIA }, data: { emailVerified: true } });
  await prisma.complimentaryAccess.create({
    data: { userId: MEDIA, planKey: "advanced", expiresAt: new Date("2040-01-01") },
  });
  tokens[ACCOUNTS] = await mintMcpToken(ACCOUNTS);
  tokens[MEDIA] = await mintMcpToken(MEDIA, `${FULL_SCOPE} media:read media:write`);
});

afterAll(async () => {
  await removeUsers(USERS);
  jest.restoreAllMocks();
  delete process.env.POST_MEDIA_SECRET;
  delete process.env.PARTNER_APP_ORIGIN;
  delete process.env.S3_STORAGE_BASE_URL;
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

type McpAccount = { accountId: string; platform: string; username: string | null; displayName: string | null };
type SchemaNode = { properties?: Record<string, SchemaNode>; items?: SchemaNode; enum?: string[] };

describe("Accounts", () => {
  const kept = "pl-accounts-x";
  const removed = "pl-accounts-bsky";
  const postId = "pl-accounts-published";

  beforeAll(async () => {
    await prisma.connectedAccount.create({
      data: {
        id: kept,
        userId: ACCOUNTS,
        platform: "x",
        platformAccountId: `${kept}-native`,
        username: "pl_kept",
        displayName: "Kept Account",
        accessToken: "unused",
      },
    });
    await connectAccount(ACCOUNTS, removed, "bluesky", { username: "pl-removed.bsky.social" });
    const result = (accountId: string, platform: string) => ({
      accountId,
      platform,
      success: true,
      postId: `${accountId}-remote`,
      postUrl: `https://example.invalid/${accountId}`,
    });
    await prisma.post.create({
      data: {
        id: postId,
        userId: ACCOUNTS,
        status: "published",
        message: "Published before a disconnect",
        publishedAt: new Date("2026-12-01T10:00:00Z"),
        accounts: { connect: [{ id: kept }, { id: removed }] },
        accountResults: { [kept]: result(kept, "x"), [removed]: result(removed, "bluesky") },
      },
    });
  });

  it("lists a web-connected account through MCP with the same id, platform, username and display name", async () => {
    const { accounts: webAccounts } = await web(ACCOUNTS).get<{ accounts: { id: string }[] }>("/api/v1/accounts");
    const { accounts: mcpAccounts } = await client(ACCOUNTS).call<{ accounts: McpAccount[] }>("list_accounts");
    expect(webAccounts.find((account) => account.id === kept)).toMatchObject({
      platform: "x",
      username: "pl_kept",
      displayName: "Kept Account",
    });
    expect(mcpAccounts.find((account) => account.accountId === kept)).toMatchObject({
      platform: "x",
      username: "pl_kept",
      displayName: "Kept Account",
    });
    expect(mcpAccounts.map((account) => account.accountId).sort()).toEqual(
      webAccounts.map((account) => account.id).sort(),
    );
  });

  it("drops a web-disconnected account from list_accounts and keeps its past publication in inspect_posts", async () => {
    await web(ACCOUNTS).delete(`/api/v1/accounts/${removed}`);
    const { accounts } = await client(ACCOUNTS).call<{ accounts: McpAccount[] }>("list_accounts");
    expect(accounts.map((account) => account.accountId)).toEqual([kept]);

    const { posts } = await client(ACCOUNTS).call<{ posts: Record<string, unknown>[] }>("inspect_posts", { postId });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      accountIds: [kept],
      disconnectedPublications: [
        { platform: "bluesky", postId: `${removed}-remote`, postUrl: `https://example.invalid/${removed}` },
      ],
    });
  });

  // KNOWN BUG: inspect_posts returns disconnectedPublications but its output schema does not declare it (lib/mcp/tools/posts.ts:448)
  it.failing("declares disconnectedPublications in the inspect_posts output schema", async () => {
    const tools = await client(ACCOUNTS).listTools();
    const output = tools.find((tool) => tool.name === "inspect_posts")?.outputSchema as SchemaNode | undefined;
    expect(Object.keys(output?.properties?.posts?.items?.properties ?? {})).toContain("disconnectedPublications");
  });
});

// ---------------------------------------------------------------------------
// Media library
// ---------------------------------------------------------------------------

describe("Media library", () => {
  beforeEach(() => peer.reset());

  it("reads and writes the same library for both clients", async () => {
    await webUpload("web.jpg");
    await mcpUpload("agent.jpg");
    const subjects = new Set(peer.calls.map((call) => call.subject));
    const tiers = new Set(peer.calls.map((call) => call.tier));
    expect(subjects).toEqual(new Set([MEDIA]));
    expect(tiers).toEqual(new Set(["advanced"]));
  });

  it("shows a web upload in list_media with the same fields", async () => {
    const { assetId } = await webUpload("beach.jpg");
    const webShelf = await webMedia<Shelf>({ action: "list" });
    const mcpShelf = await mediaTool<Shelf>("list_media");
    expect(webShelf.items.find((item) => item.id === assetId)).toMatchObject({
      name: "beach.jpg",
      mimeType: "image/jpeg",
      status: "ready",
    });
    expect(mcpShelf.items.find((item) => item.id === assetId)).toEqual(
      webShelf.items.find((item) => item.id === assetId),
    );
  });

  it("shows an MCP upload in the web library, with no photo usage until it is attached", async () => {
    const { assetId } = await mcpUpload("mountain.jpg");
    const webShelf = await webMedia<Shelf>({ action: "list" });
    expect(webShelf.items.find((item) => item.id === assetId)).toMatchObject({ name: "mountain.jpg", status: "ready" });
    expect(await webMedia({ action: "usage", assetId })).toEqual({ counts: {}, history: [] });
  });

  // CURRENT BEHAVIOR (decision pending): the web records a post-storage source for a completed upload
  // (photo usage of that file), while complete_library_upload accepts no source and records none.
  // Should agents be able to link an upload to an existing post file?
  it("records the upload source only for web completions", async () => {
    const sourceUrl = `https://storage.example.invalid/uploads/${MEDIA}/source.jpg`;
    const fromWeb = await webUpload("from-post.jpg", undefined, sourceUrl);
    const agent = await mcpUpload("from-agent.jpg");
    const sources = await prisma.mediaSource.findMany({ where: { userId: MEDIA } });
    expect(sources.map((source) => source.assetId)).toContain(fromWeb.assetId);
    expect(sources.map((source) => source.assetId)).not.toContain(agent.assetId);
    const tools = await client(MEDIA).listTools();
    const complete = tools.find((tool) => tool.name === "complete_library_upload");
    expect(Object.keys((complete?.inputSchema.properties as Record<string, unknown>) ?? {})).toEqual(["uploadId"]);
  });

  it("reflects web album create, rename, file move and delete in list_media", async () => {
    const created = await webMedia<PeerAlbum>({ action: "createAlbum", title: "Trips", requestKey: randomUUID() });
    const other = await webMedia<PeerAlbum>({ action: "createAlbum", title: "Archive", requestKey: randomUUID() });
    const { assetId } = await webUpload("trip.jpg", created.id);
    expect(await mcpAlbum(created.id)).toMatchObject({ name: "Trips", version: 1 });
    await webMedia({ action: "rename", albumId: created.id, version: 1, title: "Summer trips" });
    expect(await mcpAlbum(created.id)).toMatchObject({ name: "Summer trips", version: 2 });

    await webMedia({
      action: "file",
      albumId: other.id,
      version: 1,
      assetIds: [assetId],
      from: created.id,
      fromVersion: 2,
    });
    expect(await mcpAlbumItems(other.id)).toEqual([assetId]);
    expect(await mcpAlbumItems(created.id)).toEqual([]);

    await webMedia({ action: "deleteAlbum", albumId: created.id });
    expect(await mcpAlbum(created.id)).toBeUndefined();
  });

  it("reflects MCP album create, rename and filing in the web library", async () => {
    const created = await mediaTool<PeerAlbum>("create_media_album", { title: "Agent album", requestKey: "pl-req-1" });
    const { assetId } = await mcpUpload("agent.jpg");
    await mediaTool("organize_media", { action: "rename", albumId: created.id, version: 1, title: "Renamed" });
    await mediaTool("organize_media", { action: "file", albumId: created.id, version: 2, assetIds: [assetId] });
    const shelf = await webMedia<Shelf>({ action: "list", albumId: created.id });
    expect(shelf.albums.find((a) => a.id === created.id)).toMatchObject({ name: "Renamed", version: 3 });
    expect(shelf.items.map((item) => item.id)).toEqual([assetId]);
  });

  // CURRENT BEHAVIOR (decision pending): only the web can delete an album, and it also removes the
  // album's saved series settings (app/api/media/route.ts:51). Should MCP offer album deletion?
  it("deletes an album and its series settings only through the web", async () => {
    const created = await webMedia<PeerAlbum>({ action: "createAlbum", title: "Series", requestKey: randomUUID() });
    await prisma.seriesAlbum.create({ data: { albumId: created.id, userId: MEDIA, settings: {} } });

    const tools = await client(MEDIA).listTools();
    const organize = tools.find((tool) => tool.name === "organize_media")?.inputSchema as SchemaNode;
    expect(organize.properties?.action?.enum).not.toContain("deleteAlbum");
    const rejected = await client(MEDIA).raw("organize_media", {
      action: "deleteAlbum",
      albumId: created.id,
      version: 1,
    });
    expect(rejected.isError).toBe(true);
    expect(peer.albums.has(created.id)).toBe(true);
    expect(peer.calls.map((call) => call.input.action)).not.toContain("deleteAlbum");

    await webMedia({ action: "deleteAlbum", albumId: created.id });
    expect(peer.albums.has(created.id)).toBe(false);
    expect(await prisma.seriesAlbum.count({ where: { albumId: created.id } })).toBe(0);
  });

  it("attaches library media that the web shows on the post and counts as photo usage", async () => {
    const accountId = "pl-media-bsky";
    await connectAccount(MEDIA, accountId, "bluesky");
    const { assetId } = await mcpUpload("attach.jpg");
    const { media } = await mediaTool<{ media: { url: string; type: string; filename: string }[] }>(
      "attach_library_media",
      { assetIds: [assetId] },
    );
    expect(media).toMatchObject([{ type: "image", filename: "attach.jpg" }]);

    const created = await client(MEDIA).call<{ post: { id: string } }>("create_post", {
      message: "Library photo",
      accountIds: [accountId],
      media,
      postingMode: "schedule",
      scheduledFor: futureAt(5),
    });
    const { post } = await web(MEDIA).get<{ post: { media: { url: string; filename: string }[] } }>(
      `/api/v1/posts/${created.post.id}`,
    );
    expect(post.media).toMatchObject([{ url: media[0].url, filename: "attach.jpg" }]);
    expect(await webMedia({ action: "usage", assetId })).toMatchObject({
      counts: { [assetId]: { scheduled: 1, published: 0 } },
      history: [{ id: created.post.id, status: "scheduled" }],
    });
  });
});

// ---------------------------------------------------------------------------
// Post series
// ---------------------------------------------------------------------------

type Days = {
  id: string;
  revision: number;
  name: string;
  albumId: string;
  days: { day: number; assetIds: string[] }[];
};
type SavedDays = {
  id: string;
  revision: number;
  plan: { name: string; albumId: string; rows: { assetIds: string[] }[] };
};

describe("Post series", () => {
  let albumId: string;
  let photos: string[];

  beforeAll(async () => {
    peer.reset();
    const source = await mediaTool<PeerAlbum>("create_media_album", {
      title: "Series source",
      requestKey: "pl-series",
    });
    albumId = source.id;
    photos = [];
    for (const name of ["one", "two", "three", "four"]) {
      const { assetId } = await mcpUpload(`${name}.jpg`, albumId);
      photos.push(assetId);
    }
  });

  async function webDay(id: string) {
    const days = await webSeries<SavedDays[]>({ action: "dayList" });
    return days.find((entry) => entry.id === id);
  }
  const groups = (saved: SavedDays) => saved.plan.rows.map((row) => row.assetIds);

  it("shows an MCP-created series and its day edits in the web series view", async () => {
    const created = await mediaTool<Days>("create_post_series", {
      albumId,
      name: "Agent series",
      first: futureAt(3),
      zone: "Europe/Berlin",
      groups: [[photos[0]], [photos[1]]],
    });
    let saved = await webDay(created.id);
    expect(saved).toMatchObject({ revision: created.revision, plan: { name: "Agent series", albumId } });
    expect(groups(saved!)).toEqual([[photos[0]], [photos[1]]]);

    const edited = await mediaTool<Days>("set_series_days", {
      id: created.id,
      revision: created.revision,
      changes: [{ day: 2, assetIds: [photos[2], photos[1]] }],
    });
    saved = await webDay(created.id);
    expect(saved?.revision).toBe(edited.revision);
    expect(groups(saved!)).toEqual([[photos[0]], [photos[2], photos[1]]]);
  });

  it("removes abandoned series from web and MCP without removing source media", async () => {
    const draft = await mediaTool<Days>("create_post_series", {
      albumId,
      name: "Discard me",
      first: futureAt(3),
      zone: "UTC",
      groups: [[photos[0]]],
    });
    await webSeries({ action: "dayDelete", id: draft.id, revision: draft.revision });
    expect(await webDay(draft.id)).toBeUndefined();
    const listed = await mediaTool<Days[]>("list_post_series");
    expect(listed.some((d) => d.id === draft.id)).toBe(false);
    const next = await mediaTool<Days>("create_post_series", {
      albumId,
      name: "Keep me",
      first: futureAt(3),
      zone: "UTC",
      groups: [[photos[0]]],
    });
    expect(groups((await webDay(next.id))!)).toEqual([[photos[0]]]);
  });

  it("shows a web-saved series in list_post_series and rejects a stale MCP edit", async () => {
    const created = await mediaTool<Days>("create_post_series", {
      albumId,
      name: "Base",
      first: futureAt(4),
      zone: "UTC",
      groups: [[photos[0]]],
    });
    const base = (await webDay(created.id))!;
    const plan = { ...base.plan, name: "Edited on web", rows: [{ ...base.plan.rows[0], assetIds: [photos[3]] }] };
    const saved = await webSeries<{ revision: number }>({
      action: "daySave",
      id: created.id,
      revision: base.revision,
      plan,
    });

    const series = await mediaTool<Days[]>("list_post_series");
    const listed = series.find((entry) => entry.id === created.id);
    expect(listed).toMatchObject({
      revision: saved.revision,
      name: "Edited on web",
      days: [{ day: 1, assetIds: [photos[3]] }],
    });

    const stale = await client(MEDIA).raw("set_series_days", {
      id: created.id,
      revision: created.revision,
      changes: [{ day: 1, assetIds: [photos[0]] }],
    });
    expect(stale).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/series changed/i) }] });
    expect(await webDay(created.id)).toMatchObject({ revision: saved.revision, plan: { name: "Edited on web" } });
  });
});
