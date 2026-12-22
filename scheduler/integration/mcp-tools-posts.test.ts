jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("./support/mocks").sdkModule(),
  // Media is never fetched: sizes and provider readiness are offline, downloads and uploads are fixtures.
  hydrateRemoteMediaSizesForAccounts: jest.fn(async () => []),
  validatePostReadiness: jest.fn(async () => []),
  downloadToTempFile: jest.fn(),
  S3MediaUploader: jest.fn(),
}));
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());
jest.mock("@/lib/validation/sdk-validation", () => {
  const actual = jest.requireActual("@/lib/validation/sdk-validation");
  return { ...actual, validatePostForAccounts: jest.fn(actual.validatePostForAccounts) };
});

import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { downloadToTempFile, S3MediaUploader } from "@simple-post/sdk";

import { updateScheduledPost } from "@/lib/mcp/tools/posts";
import { prisma } from "@/lib/prisma";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";

import {
  connectAccount,
  createUser,
  errorText,
  futureAt,
  mcp,
  mintMcpToken,
  removeUsers,
  type ToolResult,
} from "./support/harness";

const BASE = "https://media.example.invalid";
const U = "tp-posts";
const PLAIN = "tp-plain";
const OTHER = "tp-other";
const EXPIRED = "tp-expired";
const USERS = [U, PLAIN, OTHER, EXPIRED];
const X = "tp-posts-x";
const LI = "tp-posts-li";
const IG = "tp-posts-ig";
const PLAIN_X = "tp-plain-x";
const PLAIN_LI = "tp-plain-li";
const owned = (user: string, name: string) => `${BASE}/uploads/${user}/${name}`;

let client: ReturnType<typeof mcp>;
let plain: ReturnType<typeof mcp>;
let other: ReturnType<typeof mcp>;
let readOnlyToken: string;
let expiredToken: string;
let tempDir: string;
let previousBase: string | undefined;

type Post = { id: string; status: string; updatedAt: string; [key: string]: unknown };
type Preview = {
  postId: string | null;
  previews: { accountId: string; platform: string; data: { message: string; media: unknown[] } }[];
  [key: string]: unknown;
};

beforeAll(async () => {
  previousBase = process.env.S3_STORAGE_BASE_URL;
  process.env.S3_STORAGE_BASE_URL = BASE;
  tempDir = await mkdtemp(path.join(tmpdir(), "tp-posts-"));
  await cleanup();
  await createUser(U, { features: ["BIGBANG"] });
  await createUser(PLAIN);
  await createUser(OTHER, { features: ["BIGBANG"] });
  await createUser(EXPIRED, { billing: "expired" });
  await connectAccount(U, X, "x");
  await connectAccount(U, LI, "linkedin");
  await connectAccount(U, IG, "instagram");
  await connectAccount(PLAIN, PLAIN_X, "x");
  await connectAccount(PLAIN, PLAIN_LI, "linkedin");
  client = mcp(await mintMcpToken(U));
  plain = mcp(await mintMcpToken(PLAIN));
  other = mcp(await mintMcpToken(OTHER));
  readOnlyToken = await mintMcpToken(U, "accounts:read posts:read");
  expiredToken = await mintMcpToken(EXPIRED);
});

afterAll(async () => {
  await cleanup();
  await rm(tempDir, { recursive: true, force: true });
  if (previousBase === undefined) delete process.env.S3_STORAGE_BASE_URL;
  else process.env.S3_STORAGE_BASE_URL = previousBase;
  await prisma.$disconnect();
});

async function cleanup() {
  await prisma.publishCheckpoint.deleteMany({ where: { accountId: { startsWith: "tp-" } } });
  await prisma.storageDeletion.deleteMany({ where: { userId: { in: USERS } } });
  await removeUsers(USERS);
}

function expectError(result: ToolResult, text: string | RegExp) {
  expect(result.isError).toBe(true);
  expect(errorText(result)).toMatch(text);
}

async function draft(args: Record<string, unknown> = {}, as = client) {
  const result = await as.call<{ post: Post }>("create_post", {
    message: "Draft",
    accountIds: [X],
    postingMode: "draft",
    ...args,
  });
  return result.post;
}

/** Inserts a post in a state MCP cannot reach on its own. */
function insertPost(id: string, data: Record<string, unknown>, accountId = X, userId = U) {
  return prisma.post.create({
    data: {
      id,
      userId,
      message: id,
      accounts: { connect: { id: accountId } },
      ...data,
    },
  });
}

const storedUtm = (id: string) => prisma.post.findUniqueOrThrow({ where: { id }, select: { linkUtm: true } });
const storedPost = (id: string) => prisma.post.findUnique({ where: { id }, include: { media: true } });

describe("discard_scheduled_post", () => {
  it("discards a draft and queues its owned media, thread media and thumbnails for deletion", async () => {
    const post = await draft({
      message: "With media",
      media: [
        { type: "image", url: owned(U, "discard-a.jpg") },
        { type: "video", url: owned(U, "discard-b.mp4"), thumbnailUrl: owned(U, "discard-b-thumb.jpg") },
      ],
      thread: [{ message: "Reply", media: [{ type: "image", url: owned(U, "discard-c.jpg") }] }],
    });

    const result = await client.call<{ post: Post; summary: Record<string, unknown> }>("discard_scheduled_post", {
      postId: post.id,
    });

    expect(result.summary).toEqual({ discarded: true, deletedMediaCount: 3 });
    expect(result.post).toMatchObject({ id: post.id, status: "draft", mediaCount: 2 });
    expect(await storedPost(post.id)).toBeNull();
    const queued = await prisma.storageDeletion.findMany({
      where: { userId: U, key: { startsWith: `uploads/${U}/discard-` } },
    });
    // Sorted here, not in SQL: the database collation orders "-" and "." differently by locale.
    const byKey = queued.map(({ key, state }) => ({ key, state })).sort((a, b) => (a.key < b.key ? -1 : 1));
    expect(byKey).toEqual(
      ["discard-a.jpg", "discard-b-thumb.jpg", "discard-b.mp4", "discard-c.jpg"].map((name) => ({
        key: `uploads/${U}/${name}`,
        state: "queued",
      })),
    );
    expect(queued.every((row) => row.dueAt.getTime() > Date.now())).toBe(true);
  });

  it("discards a future scheduled post and honours expectedUpdatedAt", async () => {
    const { post } = await client.call<{ post: Post }>("create_post", {
      message: "Scheduled",
      accountIds: [X],
      postingMode: "schedule",
      scheduledFor: futureAt(4),
    });

    expectError(
      await client.raw("discard_scheduled_post", { postId: post.id, expectedUpdatedAt: "2020-01-01T00:00:00.000Z" }),
      "This post changed",
    );
    expect(await storedPost(post.id)).not.toBeNull();

    const result = await client.raw("discard_scheduled_post", { postId: post.id, expectedUpdatedAt: post.updatedAt });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      kind: "scheduled_post_discard",
      post: { id: post.id, status: "scheduled", scheduledFor: futureAt(4) },
      summary: { discarded: true, deletedMediaCount: 0 },
    });
    expect(errorText(result)).toContain("Deleted the scheduled post");
    expect(await storedPost(post.id)).toBeNull();
  });

  it.each([
    ["published", { status: "published", publishedAt: new Date() }, "already been published"],
    ["failed", { status: "failed", errorMessage: "Rejected" }, "already been attempted"],
    ["pending", { status: "pending", scheduledFor: new Date() }, "already been published"],
    ["past-scheduled", { status: "scheduled", scheduledFor: new Date(Date.now() - 60_000) }, "due to be published"],
  ])("refuses to discard a %s post and keeps it", async (name, data, message) => {
    const id = `tp-discard-${name}`;
    await insertPost(id, {
      ...data,
      media: { create: { url: owned(U, `${name}.jpg`), type: "image", filename: "x.jpg", size: 1 } },
    });

    expectError(await client.raw("discard_scheduled_post", { postId: id }), message);

    expect(await storedPost(id)).toMatchObject({ id, status: data.status, media: [{ url: owned(U, `${name}.jpg`) }] });
    expect(await prisma.storageDeletion.count({ where: { key: `uploads/${U}/${name}.jpg` } })).toBe(0);
  });

  it("reports another user's post as not found and leaves it intact", async () => {
    const post = await draft({ message: "Private draft" });

    const result = await other.raw("discard_scheduled_post", { postId: post.id });

    expectError(result, "Couldn't find that post");
    expect(errorText(result)).not.toContain("Private draft");
    expect(await storedPost(post.id)).not.toBeNull();
  });

  it("returns the category and staggered per-account times of a BIGBANG post it discards", async () => {
    const category = await prisma.postCategory.create({
      data: { id: "tp-category-launch", userId: U, name: "Launch", color: "blue" },
    });
    const { post } = await client.call<{ post: Post }>("create_post", {
      message: "Staggered",
      accountIds: [X, LI],
      postingMode: "schedule",
      categoryId: category.id,
      accountSchedules: [
        { accountId: X, scheduledFor: futureAt(5, 9) },
        { accountId: LI, scheduledFor: futureAt(5, 11, 30) },
      ],
    });
    expect(await prisma.postAccountSchedule.count({ where: { postId: post.id } })).toBe(2);

    const result = await client.call<{ post: Post }>("discard_scheduled_post", { postId: post.id });

    expect(result.post).toMatchObject({
      id: post.id,
      status: "scheduled",
      scheduledFor: futureAt(5, 9),
      categoryId: category.id,
      category: { id: category.id, name: "Launch", color: "blue" },
    });
    expect(result.post.accountSchedules).toEqual(
      expect.arrayContaining([
        { accountId: X, platform: "x", scheduledFor: futureAt(5, 9) },
        { accountId: LI, platform: "linkedin", scheduledFor: futureAt(5, 11, 30) },
      ]),
    );
    expect(await prisma.postAccountSchedule.count({ where: { postId: post.id } })).toBe(0);
    expect(await prisma.postCategory.count({ where: { id: category.id } })).toBe(1);
  });
});

describe("show_post_preview", () => {
  it("previews a saved post by postId", async () => {
    const post = await draft({ message: "Saved preview", accountIds: [X, LI] });

    const preview = await client.call<Preview>("show_post_preview", { postId: post.id });

    expect(preview).toMatchObject({ kind: "post_preview", postId: post.id, status: "draft", message: "Saved preview" });
    expect(preview.previews.map((item: { platform: string }) => item.platform)).toEqual(["x", "linkedin"]);
    expect(preview.previews[0].data).toMatchObject({ message: "Saved preview", account: { id: X } });
    expect(preview.summary).toMatchObject({ accountCount: 2, platformCount: 2 });
  });

  it("passes alt text to the ChatGPT preview widget", async () => {
    const preview = await client.call<Preview>("show_post_preview", {
      message: "Mountain",
      accountIds: [X],
      media: [{ type: "image", url: owned(U, "mountain.jpg"), altText: "Mountain lake" }],
    });
    expect(preview.previews[0].data).toMatchObject({ media: [{ alt: "Mountain lake" }] });
  });

  it("previews unsaved inline content without creating a post", async () => {
    const before = await prisma.post.count({ where: { userId: U } });

    const preview = await client.call<Preview>("show_post_preview", {
      message: "Inline preview",
      accountIds: [IG],
      media: [{ type: "video", url: owned(U, "inline.mp4") }],
      accountOptions: { [IG]: { placement: "story" } },
    });

    expect(preview).toMatchObject({ postId: null, status: "preview", message: "Inline preview" });
    expect(preview.previews).toEqual([
      expect.objectContaining({ accountId: IG, platform: "instagram", placement: "story" }),
    ]);
    // Stories show the video only.
    expect(preview.previews[0].data.message).toBe("");
    expect(await prisma.post.count({ where: { userId: U } })).toBe(before);
  });

  it("reports another user's post as not found without its content", async () => {
    const post = await draft({ message: "Not yours" });

    const result = await other.raw("show_post_preview", { postId: post.id });

    expectError(result, "Couldn't find that SimplePost post");
    expect(errorText(result)).not.toContain("Not yours");
  });

  it("refuses a saved LinkedIn PDF preview without BIGBANG and shows it with BIGBANG", async () => {
    const pdf = { url: owned(PLAIN, "deck.pdf"), type: "document", filename: "deck.pdf", size: 10, title: "Deck" };
    await insertPost("tp-preview-pdf-plain", { status: "draft", media: { create: pdf } }, PLAIN_LI, PLAIN);
    await insertPost(
      "tp-preview-pdf",
      { status: "draft", media: { create: { ...pdf, url: owned(U, "deck.pdf") } } },
      LI,
    );

    expectError(await plain.raw("show_post_preview", { postId: "tp-preview-pdf-plain" }), "not enabled");
    expectError(
      await plain.raw("show_post_preview", {
        message: "Inline",
        accountIds: [PLAIN_LI],
        media: [{ type: "document", url: owned(PLAIN, "deck.pdf") }],
      }),
      /media\.0\.type/,
    );
    const preview = await client.call<Preview>("show_post_preview", { postId: "tp-preview-pdf" });
    expect(preview.previews[0].data.media).toEqual([
      expect.objectContaining({ type: "document", title: "Deck", url: owned(U, "deck.pdf") }),
    ]);
  });
});

describe("campaign links (utm)", () => {
  const utm = { source: "newsletter", medium: "social", campaign: "launch" };

  it("stores utm on create, tags links for validation and keeps the saved text as written", async () => {
    jest.mocked(validatePostForAccounts).mockClear();

    const post = await draft({ message: "Read https://example.com/a", utm });

    expect(post.utm).toEqual(utm);
    expect(await storedPost(post.id)).toMatchObject({ message: "Read https://example.com/a", linkUtm: utm });
    const validated = jest.mocked(validatePostForAccounts).mock.calls.at(-1)![0];
    expect(validated.message).toBe(
      "Read https://example.com/a?utm_source=newsletter&utm_medium=social&utm_campaign=launch",
    );
    const checked = await client.call<{ message: string; utm: unknown }>("validate_post", {
      message: "Read https://example.com/a",
      accountIds: [X],
      utm,
    });
    expect(checked).toMatchObject({ message: validated.message, utm });
  });

  it("replaces utm on update and clears it with null", async () => {
    const post = await draft({ message: "Read https://example.com/b", utm });

    const replaced = await client.call<{ post: Post }>("update_scheduled_post", {
      postId: post.id,
      utm: { source: "x", campaign: "spring" },
    });
    expect(replaced.post.utm).toEqual({ source: "x", campaign: "spring" });
    expect(await storedUtm(post.id)).toEqual({ linkUtm: { source: "x", campaign: "spring" } });

    const cleared = await client.call<{ post: Post }>("update_scheduled_post", { postId: post.id, utm: null });
    expect(cleared.post).not.toHaveProperty("utm");
    expect(await storedUtm(post.id)).toEqual({ linkUtm: null });
  });

  it("hides utm from accounts without BIGBANG and ignores it when sent", async () => {
    const tools = await plain.listTools();
    for (const name of ["create_post", "update_scheduled_post", "validate_post"]) {
      const schema = tools.find((tool) => tool.name === name)!.inputSchema as { properties: object };
      expect(schema.properties).not.toHaveProperty("utm");
    }

    const { post } = await plain.call<{ post: Post }>("create_post", {
      message: "Read https://example.com/c",
      accountIds: [PLAIN_X],
      postingMode: "draft",
      utm,
    });

    expect(post).not.toHaveProperty("utm");
    expect(await storedUtm(post.id)).toEqual({ linkUtm: null });
  });
});

describe("LinkedIn PDF documents", () => {
  const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
  const document = (user: string) => ({ type: "document", url: owned(user, "carousel.pdf"), title: "Carousel" });

  beforeEach(() => {
    jest.mocked(downloadToTempFile).mockReset();
    jest.mocked(downloadToTempFile).mockImplementation(async () => {
      const file = path.join(tempDir, randomUUID());
      await writeFile(file, pdfBytes);
      return file;
    });
    jest.mocked(S3MediaUploader).mockReset();
    jest
      .mocked(S3MediaUploader)
      .mockImplementation(() => ({ uploadStream: async (_stream: unknown, key: string) => `${BASE}/${key}` }) as never);
  });

  it("refuses a PDF upload without BIGBANG before storing it", async () => {
    const result = await plain.raw("upload_media", { url: "https://files.example.invalid/deck.pdf" });

    expectError(result, "not enabled");
    expect(downloadToTempFile).toHaveBeenCalledTimes(1);
    expect(S3MediaUploader).not.toHaveBeenCalled();
    expect(await prisma.storageDeletion.count({ where: { userId: PLAIN } })).toBe(0);
  });

  it("uploads a PDF as a document with BIGBANG and registers it for collection", async () => {
    const result = await client.call<Record<string, string>>("upload_media", {
      url: "https://files.example.invalid/deck.pdf",
    });

    expect(result).toMatchObject({ kind: "media_upload", type: "document", mimeType: "application/pdf" });
    expect(result.filename).toBe("deck.pdf");
    expect(result.url.startsWith(`${BASE}/uploads/${U}/`)).toBe(true);
    expect(await prisma.storageDeletion.count({ where: { key: result.url.slice(BASE.length + 1) } })).toBe(1);
  });

  it.each(["validate_post", "create_post"])("rejects document media in %s without BIGBANG", async (tool) => {
    const before = await prisma.post.count({ where: { userId: PLAIN } });

    const result = await plain.raw(tool, {
      message: "Deck",
      accountIds: [PLAIN_LI],
      postingMode: "draft",
      media: [document(PLAIN)],
    });

    expectError(result, /media\.0\.type/);
    expect(await prisma.post.count({ where: { userId: PLAIN } })).toBe(before);
  });

  it("rejects document media in update_scheduled_post without BIGBANG and keeps the post", async () => {
    const post = await draft({ message: "Plain", accountIds: [PLAIN_LI] }, plain);

    expectError(
      await plain.raw("update_scheduled_post", { postId: post.id, media: [document(PLAIN)] }),
      /media\.0\.type/,
    );

    expect(await storedPost(post.id)).toMatchObject({ media: [] });
  });

  it("refuses document media in the update_scheduled_post handler itself without BIGBANG", async () => {
    const post = await draft({ message: "Plain", accountIds: [PLAIN_LI] }, plain);

    // The MCP schema strips documents first, so call the registered handler's implementation directly.
    await expect(
      updateScheduledPost(PLAIN, { postId: post.id, media: [document(PLAIN)] } as never),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await storedPost(post.id)).toMatchObject({ media: [] });
  });

  it("refuses to schedule a previously saved PDF draft without BIGBANG and leaves it unchanged", async () => {
    await insertPost(
      "tp-pdf-legacy",
      {
        status: "draft",
        media: { create: { url: owned(PLAIN, "legacy.pdf"), type: "document", filename: "legacy.pdf", size: 10 } },
      },
      PLAIN_LI,
      PLAIN,
    );

    const result = await plain.raw("update_scheduled_post", {
      postId: "tp-pdf-legacy",
      postingMode: "schedule",
      scheduledFor: futureAt(3),
    });

    expect(await storedPost("tp-pdf-legacy")).toMatchObject({ status: "draft", scheduledFor: null });
    expectError(result, "not enabled");
  });

  it("accepts document media on every write path with BIGBANG", async () => {
    const checked = await client.call<{ isValid: boolean }>("validate_post", {
      message: "Deck",
      accountIds: [LI],
      media: [document(U)],
    });
    expect(checked.isValid).toBe(true);
    const post = await draft({ message: "Deck", accountIds: [LI], media: [document(U)] });
    expect(await storedPost(post.id)).toMatchObject({
      media: [{ type: "document", title: "Carousel", url: owned(U, "carousel.pdf") }],
    });
    await client.call("update_scheduled_post", { postId: post.id, media: [{ ...document(U), title: "Renamed" }] });
    expect(await storedPost(post.id)).toMatchObject({ media: [{ title: "Renamed" }] });
  });
});

describe("Instagram Stories", () => {
  const video = { type: "video", url: owned(U, "story.mp4") };

  it("stores a story placement and reports it from inspect_posts", async () => {
    const { post } = await client.call<{ post: Post }>("create_post", {
      message: "Story",
      accountIds: [IG],
      postingMode: "schedule",
      scheduledFor: futureAt(3),
      media: [video],
      accountOptions: { [IG]: { placement: "story" } },
    });

    expect(await storedPost(post.id)).toMatchObject({ accountOptions: { [IG]: { placement: "story" } } });
    const inspected = await client.call<{ posts: Post[] }>("inspect_posts", { postId: post.id });
    expect(inspected.posts[0]).toMatchObject({ accountOptions: { [IG]: { placement: "story" } }, status: "scheduled" });
    expect(inspected.posts[0]).not.toHaveProperty("placementResults");
  });

  it("retries only the failed story placement through update_scheduled_post", async () => {
    const id = "tp-story-failed";
    await insertPost(
      id,
      {
        status: "failed",
        scheduledFor: new Date(Date.now() - 3_600_000),
        errorMessage: "Story rejected",
        accountOptions: { [IG]: { placement: "both" } },
        accountResults: {
          [IG]: {
            accountId: IG,
            platform: "instagram",
            success: false,
            error: "PUBLISH_REJECTED",
            placementResults: [
              { placement: "post", success: true, postId: "ig-post-1" },
              { placement: "story", success: false, error: "PUBLISH_REJECTED", message: "Story rejected" },
            ],
          },
        },
        media: { create: { url: owned(U, "both.mp4"), type: "video", filename: "both.mp4", size: 100 } },
      },
      IG,
    );
    await prisma.publishCheckpoint.create({
      data: { postId: id, accountId: IG, operation: "publish", segment: 0, fingerprint: "tp", state: "done" },
    });

    const inspected = await client.call<{ posts: Post[] }>("inspect_posts", { postId: id });
    expect(inspected.posts[0]).toMatchObject({
      status: "failed",
      placementResults: {
        [IG]: [
          { placement: "post", success: true },
          { placement: "story", success: false, error: "PUBLISH_REJECTED" },
        ],
      },
    });
    const { updatedAt } = inspected.posts[0];

    expectError(
      await client.raw("update_scheduled_post", {
        postId: id,
        postingMode: "schedule",
        scheduledFor: futureAt(2),
        expectedUpdatedAt: updatedAt,
        message: "Changed",
      }),
      "To retry confirmed Meta placement failures",
    );

    const retried = await client.raw("update_scheduled_post", {
      postId: id,
      postingMode: "schedule",
      scheduledFor: futureAt(2),
      expectedUpdatedAt: updatedAt,
    });
    expect(retried.isError).toBeFalsy();
    expect(retried.structuredContent).toMatchObject({
      kind: "scheduled_post_update",
      retryKind: "story",
      post: { id, status: "scheduled", scheduledFor: futureAt(2), accountOptions: { [IG]: { placement: "both" } } },
      summary: { statusChanged: true, scheduledForChanged: true, messageChanged: false },
    });
    expect(errorText(retried)).toContain("Placements that already published will be skipped");
    expect(await storedPost(id)).toMatchObject({ status: "scheduled", message: id });
  });
});

describe("first comment", () => {
  const columns = (id: string) =>
    prisma.post.findUniqueOrThrow({
      where: { id },
      select: { firstCommentEnabled: true, firstCommentText: true, firstCommentDelayMinutes: true },
    });

  it("creates, changes and clears a first comment through MCP", async () => {
    const { post } = await client.call<{ post: Post }>("create_post", {
      message: "With comment",
      accountIds: [X],
      postingMode: "schedule",
      scheduledFor: futureAt(3),
      firstComment: { enabled: true, text: "Link in here", delayMinutes: 5 },
    });
    expect(await columns(post.id)).toEqual({
      firstCommentEnabled: true,
      firstCommentText: "Link in here",
      firstCommentDelayMinutes: 5,
    });

    const changed = await client.call<{ post: Post; summary: Record<string, unknown> }>("update_scheduled_post", {
      postId: post.id,
      firstComment: { enabled: true, text: "  Updated link  ", delayMinutes: 30 },
    });
    expect(changed.summary.firstCommentChanged).toBe(true);
    expect(changed.post).toMatchObject({ firstCommentEnabled: true, firstCommentText: "Updated link" });
    expect(await columns(post.id)).toEqual({
      firstCommentEnabled: true,
      firstCommentText: "Updated link",
      firstCommentDelayMinutes: 30,
    });

    await client.call("update_scheduled_post", { postId: post.id, message: "Edited text" });
    expect(await columns(post.id)).toMatchObject({ firstCommentText: "Updated link" });

    await client.call("update_scheduled_post", { postId: post.id, firstComment: null });
    expect(await columns(post.id)).toEqual({
      firstCommentEnabled: false,
      firstCommentText: null,
      firstCommentDelayMinutes: 0,
    });
  });

  it("hides the first comment from accounts without BIGBANG and ignores it when sent", async () => {
    const tools = await plain.listTools();
    for (const name of ["create_post", "update_scheduled_post"]) {
      const schema = tools.find((tool) => tool.name === name)!.inputSchema as { properties: object };
      expect(schema.properties).not.toHaveProperty("firstComment");
    }

    const post = await draft(
      { accountIds: [PLAIN_X], firstComment: { enabled: true, text: "Hi", delayMinutes: 0 } },
      plain,
    );
    // The stripped field leaves nothing to change.
    expectError(
      await plain.raw("update_scheduled_post", {
        postId: post.id,
        firstComment: { enabled: true, text: "Hi", delayMinutes: 0 },
      }),
      "Nothing to update",
    );

    expect(await columns(post.id)).toEqual({
      firstCommentEnabled: false,
      firstCommentText: null,
      firstCommentDelayMinutes: 0,
    });
  });
});

describe("record_threads_schedule", () => {
  const input = {
    handle: "TpCreator",
    message: "Sponsored",
    scheduledFor: futureAt(6, 10),
    idempotencyKey: "tp-threads-1",
  };

  it("records a calendar placeholder once per idempotency key", async () => {
    const first = await client.call<Record<string, string>>("record_threads_schedule", input);
    const retry = await client.call<Record<string, string>>("record_threads_schedule", input);

    expect(first).toEqual({
      id: expect.any(String),
      handle: "tpcreator",
      scheduledFor: input.scheduledFor,
      threadsUrl: "https://www.threads.com/@tpcreator",
    });
    expect(retry).toEqual(first);
    expect(await prisma.threadsScheduleMarker.findMany({ where: { userId: U } })).toEqual([
      expect.objectContaining({ id: first.id, workspaceId: null, message: "Sponsored" }),
    ]);
  });

  it.each([
    ["a token without posts:write", () => readOnlyToken],
    ["an expired trial", () => expiredToken],
  ])("is unavailable to %s", async (_label, session) => {
    const as = mcp(session());
    const tools = await as.listTools();
    expect(tools.map((tool) => tool.name)).not.toContain("record_threads_schedule");

    const result = await as.raw("record_threads_schedule", { ...input, idempotencyKey: "tp-threads-denied" });

    expect(result.protocolError).toMatchObject({ message: "Tool record_threads_schedule not found" });
    expect(await prisma.threadsScheduleMarker.count({ where: { idempotencyKey: "tp-threads-denied" } })).toBe(0);
  });
});
