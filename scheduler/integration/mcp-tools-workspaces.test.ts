jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("./support/mocks").sdkModule(),
  // Workspace uploads read a fixture file instead of fetching the URL.
  downloadToTempFile: jest.fn(),
}));
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());
jest.mock("@/lib/resend/notification-email", () => ({ sendNotificationEmail: jest.fn() }));

import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { downloadToTempFile } from "@simple-post/sdk";

import { prisma } from "@/lib/prisma";
import { sendNotificationEmail } from "@/lib/resend/notification-email";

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

import type { Feature } from "@prisma/client";

const OWNER = "tp-ws-owner";
const ADMIN = "tp-ws-admin";
const EDITOR = "tp-ws-editor";
const VIEWER = "tp-ws-viewer";
const OUTSIDER = "tp-ws-outsider";
const LAPSED = "tp-ws-lapsed";
const USERS = [OWNER, ADMIN, EDITOR, VIEWER, OUTSIDER, LAPSED];
const BASE = "https://media.example.invalid";
const FORBIDDEN = "Your workspace permissions do not allow this action";
const email = (id: string) => `${id}@example.invalid`;

type Client = ReturnType<typeof mcp>;
const as: Record<string, Client> = {};
let tempDir: string;
let previousBase: string | undefined;
let accountSeq = 0;

async function addUser(id: string, features: Feature[], billing: "trial" | "expired" = "trial") {
  await createUser(id, { features: ["TEAM_WORKSPACES", ...features], billing });
  await prisma.user.update({ where: { id }, data: { emailVerified: true } });
  as[id] = mcp(await mintMcpToken(id));
}

beforeAll(async () => {
  previousBase = process.env.S3_STORAGE_BASE_URL;
  process.env.S3_STORAGE_BASE_URL = BASE;
  tempDir = await mkdtemp(path.join(tmpdir(), "tp-ws-"));
  await cleanup();
  await addUser(OWNER, ["BIGBANG"]);
  await addUser(ADMIN, []);
  await addUser(EDITOR, []);
  await addUser(VIEWER, []);
  await addUser(OUTSIDER, ["BIGBANG", "POST_ANALYTICS", "SOCIAL_INBOX", "PLUGIN_EXTENSIONS", "ENGAGEMENT_ADVANCED"]);
  await addUser(LAPSED, [], "expired");
});

afterAll(async () => {
  await cleanup();
  await rm(tempDir, { recursive: true, force: true });
  if (previousBase === undefined) delete process.env.S3_STORAGE_BASE_URL;
  else process.env.S3_STORAGE_BASE_URL = previousBase;
  await prisma.$disconnect();
});

async function cleanup() {
  await prisma.storageDeletion.deleteMany({ where: { userId: { in: USERS } } });
  await removeUsers(USERS);
}

function expectError(result: ToolResult, text: string, code?: string) {
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain(text);
  if (code) expect(errorText(result)).toContain(`"code":"${code}"`);
}

/** Creates a workspace through MCP and joins an admin, an editor and a viewer through invitations. */
async function team(name: string) {
  const { id } = await as[OWNER].call<{ id: string }>("manage_workspaces", {
    command: { action: "create", name, icon: "T", description: "" },
  });
  for (const [user, role] of [
    [ADMIN, "Admin"],
    [EDITOR, "Editor"],
    [VIEWER, "Viewer"],
  ]) {
    const invite = await as[OWNER].call<{ id: string }>("manage_team_workspace", {
      workspaceId: id,
      command: { action: "invite", email: email(user), role, approver: false },
    });
    await as[user].call("manage_workspaces", { command: { action: "accept", workspaceId: id, inviteId: invite.id } });
  }
  return id;
}

async function connectWorkspaceAccount(workspaceId: string, displayName = "Team brand") {
  accountSeq += 1;
  const id = `tp-ws-account-${accountSeq}`;
  await connectAccount(OWNER, id, "linkedin", { workspaceId });
  return prisma.connectedAccount.update({ where: { id }, data: { displayName } });
}

function stageDownload(bytes: Buffer) {
  jest.mocked(downloadToTempFile).mockImplementation(async () => {
    const file = path.join(tempDir, randomUUID());
    await writeFile(file, bytes);
    return file;
  });
}

const role = (workspaceId: string, userId: string) =>
  prisma.teamMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, select: { role: true } });

describe("manage_workspaces", () => {
  it("creates a team workspace with its creator as admin and the default workflow", async () => {
    const created = await as[OWNER].call<{ id: string }>("manage_workspaces", {
      command: { action: "create", name: "Created team", icon: "C", description: "Launches", color: "teal" },
    });

    expect(await prisma.teamWorkspace.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
      creatorId: OWNER,
      name: "Created team",
      color: "teal",
    });
    expect(await role(created.id, OWNER)).toEqual({ role: "Admin" });
    const states = await prisma.teamState.findMany({
      where: { workspaceId: created.id },
      orderBy: { position: "asc" },
    });
    expect(states.map((state) => state.kind)).toEqual(["draft", "review", "approved"]);
    const listed = await as[OWNER].call<{ workspaces: { id: string; role: string; canManage: boolean }[] }>(
      "list_workspaces",
    );
    expect(listed.workspaces).toContainEqual(
      expect.objectContaining({ id: created.id, role: "Admin", canManage: true }),
    );
  });

  it("accepts an invitation only for the invited verified email, once", async () => {
    const { id } = await as[OWNER].call<{ id: string }>("manage_workspaces", {
      command: { action: "create", name: "Invite team", icon: "I", description: "" },
    });
    const invite = await as[OWNER].call<{ id: string }>("manage_team_workspace", {
      workspaceId: id,
      command: { action: "invite", email: email(EDITOR), role: "Editor", approver: true },
    });
    const pending = await as[EDITOR].call<{ invites: { id: string; workspace: { name: string } }[] }>(
      "list_workspaces",
    );
    expect(pending.invites).toContainEqual(
      expect.objectContaining({ id: invite.id, workspace: { name: "Invite team" } }),
    );

    const accept = { command: { action: "accept", workspaceId: id, inviteId: invite.id } };
    expectError(await as[VIEWER].raw("manage_workspaces", accept), "Invitation expired or unavailable");
    expect(await as[EDITOR].call("manage_workspaces", accept)).toEqual({ id });
    expectError(await as[EDITOR].raw("manage_workspaces", accept), "Invitation expired or unavailable");

    expect(
      await prisma.teamMember.findUnique({ where: { workspaceId_userId: { workspaceId: id, userId: EDITOR } } }),
    ).toMatchObject({ role: "Editor", approver: true });
    expect(await role(id, VIEWER)).toBeNull();
    expect(await prisma.teamInvite.count({ where: { workspaceId: id } })).toBe(0);
  });

  it("updates only the caller's Personal Workspace settings", async () => {
    const result = await as[VIEWER].call("manage_workspaces", {
      command: { action: "personalSettings", name: "Viewer home", color: "#12AB34" },
    });

    expect(result).toEqual({ personal: { name: "Viewer home", color: "#12ab34", logo: null } });
    expect(
      await prisma.user.findUniqueOrThrow({
        where: { id: VIEWER },
        select: { personalWorkspaceName: true, personalWorkspaceColor: true },
      }),
    ).toEqual({ personalWorkspaceName: "Viewer home", personalWorkspaceColor: "#12ab34" });
    expect(
      await prisma.user.findUniqueOrThrow({ where: { id: EDITOR }, select: { personalWorkspaceName: true } }),
    ).not.toEqual({ personalWorkspaceName: "Viewer home" });
  });
});

describe("manage_team_workspace", () => {
  let workspaceId: string;
  beforeAll(async () => {
    workspaceId = await team("Managed team");
  });

  const commands = {
    rename: { action: "settings", name: "Renamed", icon: "R", description: "" },
    invite: { action: "invite", email: "tp-ws-new@example.invalid", role: "Editor", approver: false },
    changeRole: { action: "member", userId: VIEWER, role: "Editor", approver: false },
    removeMember: { action: "remove", userId: VIEWER },
    deleteWorkspace: { action: "deleteWorkspace", name: "Managed team" },
  };

  it.each(Object.keys(commands).flatMap((action) => [EDITOR, VIEWER].map((user) => [action, user] as const)))(
    "refuses %s for the %s role and changes nothing",
    async (action, user) => {
      const result = await as[user].raw("manage_team_workspace", {
        workspaceId,
        command: commands[action as keyof typeof commands],
      });

      expectError(result, FORBIDDEN, "FORBIDDEN");
      expect(await prisma.teamWorkspace.findUniqueOrThrow({ where: { id: workspaceId } })).toMatchObject({
        name: "Managed team",
      });
      expect(await role(workspaceId, VIEWER)).toEqual({ role: "Viewer" });
      expect(await prisma.teamInvite.count({ where: { workspaceId } })).toBe(0);
    },
  );

  it("lets an invited admin rename, invite, change a role and remove a member", async () => {
    jest.mocked(sendNotificationEmail).mockClear();
    const admin = as[ADMIN];

    expect(await admin.call("manage_team_workspace", { workspaceId, command: commands.rename })).toMatchObject({
      workspaceId,
      action: "settings",
    });
    expect(await prisma.teamWorkspace.findUniqueOrThrow({ where: { id: workspaceId } })).toMatchObject({
      name: "Renamed",
      icon: "R",
    });

    const invited = await admin.call<{ id: string; invitationEmailSent: boolean }>("manage_team_workspace", {
      workspaceId,
      command: commands.invite,
    });
    expect(invited.invitationEmailSent).toBe(true);
    expect(await prisma.teamInvite.findUniqueOrThrow({ where: { id: invited.id } })).toMatchObject({
      email: "tp-ws-new@example.invalid",
      role: "Editor",
      inviterEmail: email(ADMIN),
    });
    expect(sendNotificationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "tp-ws-new@example.invalid", subject: "You're invited to Renamed" }),
      `workspace-invite/${invited.id}`,
    );

    await admin.call("manage_team_workspace", { workspaceId, command: commands.changeRole });
    expect(await role(workspaceId, VIEWER)).toEqual({ role: "Editor" });

    await admin.call("manage_team_workspace", { workspaceId, command: commands.removeMember });
    expect(await role(workspaceId, VIEWER)).toBeNull();
    expectError(await as[VIEWER].raw("get_team_workspace", { workspaceId }), "Workspace not found", "NOT_FOUND");
  });

  it("keeps the owner an admin", async () => {
    expectError(
      await as[ADMIN].raw("manage_team_workspace", {
        workspaceId,
        command: { action: "member", userId: OWNER, role: "Viewer", approver: false },
      }),
      "Remove the workspace owner",
    );
    expect(await role(workspaceId, OWNER)).toEqual({ role: "Admin" });
  });
});

describe("deleting a team workspace", () => {
  it("requires the exact name and removes its posts, deliveries, slots, categories, files and accounts", async () => {
    const workspaceId = await team("Doomed team");
    const account = await connectWorkspaceAccount(workspaceId);
    const category = await prisma.postCategory.create({
      data: { userId: OWNER, workspaceId, name: "Doomed category", color: "red" },
    });
    await prisma.postingSlot.create({ data: { userId: OWNER, workspaceId, time: "09:00", weekdays: [1, 3] } });
    await prisma.threadsScheduleMarker.create({
      data: {
        userId: OWNER,
        workspaceId,
        idempotencyKey: "tp-ws-doomed",
        handle: "doomed",
        message: "",
        scheduledFor: new Date(futureAt(3)),
        threadsUrl: "https://www.threads.com/@doomed",
      },
    });
    await as[EDITOR].call("update_workspace_post", {
      workspaceId,
      command: {
        action: "createPost",
        plannedAt: futureAt(4),
        ownerId: null,
        dueAt: null,
        variants: [{ platform: "linkedin", accountId: null, caption: "Draft", fileIds: [], options: {} }],
      },
    });
    stageDownload(Buffer.from("%PDF-1.4\nDoomed\n"));
    await as[OWNER].call("upload_workspace_file", { workspaceId, url: "https://files.example.invalid/doomed.pdf" });
    const delivery = await prisma.post.create({
      data: {
        userId: OWNER,
        message: "Delivery",
        status: "scheduled",
        scheduledFor: new Date(futureAt(4)),
        accounts: { connect: { id: account.id } },
        media: { create: { url: `${BASE}/uploads/${OWNER}/doomed.jpg`, type: "image", filename: "a.jpg", size: 1 } },
      },
    });
    const personal = await prisma.post.create({ data: { userId: OWNER, message: "Personal", status: "draft" } });

    expectError(
      await as[ADMIN].raw("manage_team_workspace", {
        workspaceId,
        command: { action: "deleteWorkspace", name: "doomed" },
      }),
      "Workspace not found",
    );
    expect(await prisma.teamWorkspace.count({ where: { id: workspaceId } })).toBe(1);

    await as[ADMIN].call("manage_team_workspace", {
      workspaceId,
      command: { action: "deleteWorkspace", name: "Doomed team" },
    });

    expect(await prisma.teamWorkspace.count({ where: { id: workspaceId } })).toBe(0);
    expect(
      await Promise.all([
        prisma.teamPost.count({ where: { workspaceId } }),
        prisma.teamFile.count({ where: { workspaceId } }),
        prisma.teamMember.count({ where: { workspaceId } }),
        prisma.postingSlot.count({ where: { workspaceId } }),
        prisma.postCategory.count({ where: { id: category.id } }),
        prisma.threadsScheduleMarker.count({ where: { workspaceId } }),
        prisma.connectedAccount.count({ where: { id: account.id } }),
        prisma.post.count({ where: { id: delivery.id } }),
      ]),
    ).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await prisma.storageDeletion.findUnique({ where: { key: `uploads/${OWNER}/doomed.jpg` } })).toMatchObject({
      state: "queued",
    });
    expect(await prisma.post.count({ where: { id: personal.id } })).toBe(1);
    const listed = await as[EDITOR].call<{ workspaces: { id: string }[] }>("list_workspaces");
    expect(listed.workspaces.map((entry) => entry.id)).not.toContain(workspaceId);
  });
});

describe("workspace connections", () => {
  let workspaceId: string;
  beforeAll(async () => {
    workspaceId = await team("Connected team");
  });

  it("lists accounts to every member and connection links only to admins", async () => {
    const account = await connectWorkspaceAccount(workspaceId, "Listed brand");

    for (const [user, canManage, links] of [
      [OWNER, true, true],
      [ADMIN, false, true],
      [EDITOR, false, false],
      [VIEWER, false, false],
    ] as const) {
      const result = await as[user].call<Record<string, unknown> & { accounts: Record<string, unknown>[] }>(
        "get_workspace_connections",
        { workspaceId },
      );
      expect(result).toMatchObject({ workspaceId, canManage });
      expect(result.accounts).toContainEqual(
        expect.objectContaining({ accountId: account.id, platform: "linkedin", displayName: "Listed brand" }),
      );
      expect(Boolean(result.connectUrl)).toBe(links);
      expect(result.accounts.every((entry) => Boolean(entry.reconnectUrl) === links)).toBe(true);
    }
    // Personal accounts never appear in a team listing.
    await connectAccount(OWNER, "tp-ws-personal", "x");
    const owner = await as[OWNER].call<{ accounts: { accountId: string }[] }>("get_workspace_connections", {
      workspaceId,
    });
    expect(owner.accounts.map((entry) => entry.accountId)).not.toContain("tp-ws-personal");
  });

  it.each([ADMIN, EDITOR, VIEWER])("refuses to let %s disconnect a workspace account", async (user) => {
    const account = await connectWorkspaceAccount(workspaceId);

    expectError(
      await as[user].raw("disconnect_workspace_account", { workspaceId, accountId: account.id }),
      FORBIDDEN,
      "FORBIDDEN",
    );

    expect(await prisma.connectedAccount.count({ where: { id: account.id } })).toBe(1);
  });

  it("lets the owner disconnect an account, which removes it from listings and scheduled deliveries", async () => {
    const account = await connectWorkspaceAccount(workspaceId, "Removed brand");
    const other = await connectWorkspaceAccount(workspaceId, "Kept brand");
    const delivery = await prisma.post.create({
      data: {
        userId: OWNER,
        message: "Two accounts",
        status: "scheduled",
        scheduledFor: new Date(futureAt(4)),
        accounts: { connect: [{ id: account.id }, { id: other.id }] },
      },
    });

    const result = await as[OWNER].call("disconnect_workspace_account", { workspaceId, accountId: account.id });

    expect(result).toEqual({ disconnected: true, workspaceId, accountId: account.id });
    expect(await prisma.connectedAccount.count({ where: { id: account.id } })).toBe(0);
    const listed = await as[ADMIN].call<{ accounts: { accountId: string }[] }>("get_workspace_connections", {
      workspaceId,
    });
    expect(listed.accounts.map((entry) => entry.accountId)).not.toContain(account.id);
    expect(
      await prisma.post.findUniqueOrThrow({
        where: { id: delivery.id },
        include: { accounts: { select: { id: true } } },
      }),
    ).toMatchObject({ status: "scheduled", accounts: [{ id: other.id }] });
    expectError(
      await as[OWNER].raw("disconnect_workspace_account", { workspaceId, accountId: account.id }),
      "Account not found",
      "NOT_FOUND",
    );
  });

  // CURRENT BEHAVIOR (decision pending): should disconnecting a delivery's only account leave a scheduled post with no accounts?
  it("keeps a scheduled delivery whose only account was disconnected", async () => {
    const account = await connectWorkspaceAccount(workspaceId);
    const delivery = await prisma.post.create({
      data: {
        userId: OWNER,
        message: "Only account",
        status: "scheduled",
        scheduledFor: new Date(futureAt(4)),
        accounts: { connect: { id: account.id } },
      },
    });

    await as[OWNER].call("disconnect_workspace_account", { workspaceId, accountId: account.id });

    expect(
      await prisma.post.findUniqueOrThrow({
        where: { id: delivery.id },
        include: { accounts: { select: { id: true } } },
      }),
    ).toMatchObject({ status: "scheduled", accounts: [] });
  });

  it("refuses a Personal account and another workspace's account", async () => {
    await connectAccount(OWNER, "tp-ws-personal-2", "x");
    const otherWorkspace = await team("Neighbour team");
    const foreign = await connectWorkspaceAccount(otherWorkspace);

    for (const accountId of ["tp-ws-personal-2", foreign.id])
      expectError(
        await as[OWNER].raw("disconnect_workspace_account", { workspaceId, accountId }),
        "Account not found",
        "NOT_FOUND",
      );

    expect(await prisma.connectedAccount.count({ where: { id: { in: ["tp-ws-personal-2", foreign.id] } } })).toBe(2);
  });

  it("hides disconnecting from a read-only session but keeps the connection listing", async () => {
    const { id } = await as[LAPSED].call<{ id: string }>("manage_workspaces", {
      command: { action: "create", name: "Lapsed team", icon: "L", description: "" },
    });
    await connectAccount(LAPSED, "tp-ws-lapsed-account", "linkedin", { workspaceId: id });

    const tools = await as[LAPSED].listTools();
    const names = tools.map((tool) => tool.name);
    expect(names).toContain("get_workspace_connections");
    expect(names).not.toContain("disconnect_workspace_account");
    const result = await as[LAPSED].raw("disconnect_workspace_account", {
      workspaceId: id,
      accountId: "tp-ws-lapsed-account",
    });
    expect(result.protocolError).toMatchObject({ message: "Tool disconnect_workspace_account not found" });
    expect(await as[LAPSED].call("get_workspace_connections", { workspaceId: id })).toMatchObject({
      accounts: [expect.objectContaining({ accountId: "tp-ws-lapsed-account" })],
    });
    expect(await prisma.connectedAccount.count({ where: { id: "tp-ws-lapsed-account" } })).toBe(1);
  });
});

describe("workspace files", () => {
  const CHUNK = 256 * 1024;
  // A UTF-8 text body after a PDF signature, with a three-byte "€" split across the first chunk boundary.
  const header = "%PDF-1.4\n";
  const text = Buffer.concat([
    Buffer.from(header + "a".repeat(CHUNK - 2 - header.length)),
    Buffer.from("€ tail text ünïcödé\n"),
  ]);
  let workspaceId: string;
  let fileId: string;

  type Chunk = { fileId: string; size: number; offset: number; base64: string; nextOffset?: number; name: string };
  const read = (user: string, offset?: number) =>
    as[user].raw("read_workspace_file", { workspaceId, fileId, ...(offset === undefined ? {} : { offset }) });
  const bytes = (result: ToolResult) => Buffer.from((result.structuredContent as Chunk).base64, "base64");

  beforeAll(async () => {
    workspaceId = await team("File team");
    stageDownload(text);
    const saved = await as[OWNER].call<{ id: string; filename: string; mime: string; size: number; url: string }>(
      "upload_workspace_file",
      { workspaceId, url: "https://files.example.invalid/notes.pdf" },
    );
    fileId = saved.id;
    expect(saved).toMatchObject({ filename: "notes.pdf", mime: "application/pdf", size: text.length });
    expect(saved.url).toMatch(new RegExp(`/api/v1/workspaces/${workspaceId}/files/${fileId}$`));
  });

  it("returns metadata without bytes when no offset is given", async () => {
    const result = await read(VIEWER);

    expect(result.structuredContent).toEqual({
      fileId,
      name: "notes.pdf",
      mime: "application/pdf",
      size: text.length,
      url: expect.stringContaining(fileId),
    });
  });

  it("reads byte-exact chunks across a multi-byte character on the chunk boundary", async () => {
    const first = await read(VIEWER, 0);
    expect(first.structuredContent).toMatchObject({ offset: 0, nextOffset: CHUNK });
    expect(bytes(first)).toEqual(text.subarray(0, CHUNK));
    // The chunk ends inside "€" (E2 82 | AC); chunks are bytes, not text.
    expect([...bytes(first).subarray(-2)]).toEqual([...Buffer.from("€").subarray(0, 2)]);
    expect(first.content?.[1]).toMatchObject({
      type: "resource",
      resource: {
        uri: expect.stringMatching(new RegExp(`#bytes=0-${CHUNK - 1}$`)),
        mimeType: "application/octet-stream",
      },
    });

    const second = await read(VIEWER, CHUNK);
    expect(second.structuredContent).not.toHaveProperty("nextOffset");
    expect(bytes(second)[0]).toBe(Buffer.from("€")[2]);
    expect(Buffer.concat([bytes(first), bytes(second)]).toString("utf8")).toBe(text.toString("utf8"));
  });

  it("reads from the middle, up to the last byte, and refuses offsets past the end", async () => {
    const middle = await read(EDITOR, 10);
    expect(middle.structuredContent).toMatchObject({ offset: 10, nextOffset: 10 + CHUNK });
    expect(bytes(middle)).toEqual(text.subarray(10, 10 + CHUNK));
    const rest = await read(EDITOR, 10 + CHUNK);
    expect(bytes(rest)).toEqual(text.subarray(10 + CHUNK));

    const last = await read(EDITOR, text.length - 1);
    expect(bytes(last)).toEqual(Buffer.from("\n"));
    expect(last.structuredContent).not.toHaveProperty("nextOffset");

    expectError(await read(EDITOR, text.length), "Offset exceeds file size");
    expectError(await read(EDITOR, text.length + 1000), "Offset exceeds file size");
  });

  it("denies a non-member reading or uploading without fetching the source", async () => {
    jest.mocked(downloadToTempFile).mockClear();

    const reading = await read(OUTSIDER, 0);
    const uploading = await as[OUTSIDER].raw("upload_workspace_file", {
      workspaceId,
      url: "https://files.example.invalid/x.pdf",
    });

    expectError(reading, "File not found", "NOT_FOUND");
    expect(JSON.stringify(reading)).not.toContain("notes.pdf");
    expectError(uploading, "Workspace not found", "NOT_FOUND");
    expect(downloadToTempFile).not.toHaveBeenCalled();
  });

  it("lets editors upload but not viewers, and requires BIGBANG for a PDF", async () => {
    const before = await prisma.teamFile.count({ where: { workspaceId } });
    stageDownload(Buffer.from("%PDF-1.4\nEditor\n"));

    expectError(
      await as[VIEWER].raw("upload_workspace_file", { workspaceId, url: "https://files.example.invalid/v.pdf" }),
      FORBIDDEN,
      "FORBIDDEN",
    );
    expectError(
      await as[EDITOR].raw("upload_workspace_file", { workspaceId, url: "https://files.example.invalid/e.pdf" }),
      "not enabled",
      "FORBIDDEN",
    );
    expect(await prisma.teamFile.count({ where: { workspaceId } })).toBe(before);

    stageDownload(Buffer.concat([Buffer.from("\0\0\0\u0018ftypisom"), Buffer.from("video bytes")]));
    const video = await as[EDITOR].call("upload_workspace_file", {
      workspaceId,
      url: "https://files.example.invalid/clip.mp4",
    });
    expect(video).toMatchObject({ filename: "clip.mp4", mime: "video/mp4" });
    expect(await prisma.teamFile.count({ where: { workspaceId } })).toBe(before + 1);
  });
});

describe("non-member isolation", () => {
  const SECRET = "tp Hidden Team";
  let workspaceId: string;
  let accountId: string;
  let fileId: string;
  let postId: string;

  beforeAll(async () => {
    workspaceId = await team(SECRET);
    ({ id: accountId } = await connectWorkspaceAccount(workspaceId, "tp Hidden Brand"));
    stageDownload(Buffer.from("%PDF-1.4\ntp hidden file\n"));
    ({ id: fileId } = await as[OWNER].call<{ id: string }>("upload_workspace_file", {
      workspaceId,
      url: "https://files.example.invalid/tp-hidden.pdf",
    }));
    ({ postId } = await as[EDITOR].call<{ postId: string }>("update_workspace_post", {
      workspaceId,
      command: {
        action: "createPost",
        plannedAt: null,
        ownerId: null,
        dueAt: null,
        variants: [{ platform: "linkedin", accountId: null, caption: "tp hidden caption", fileIds: [], options: {} }],
      },
    }));
  });

  const args = (): Record<string, Record<string, unknown>> => ({
    get_team_workspace: {},
    get_simplepost_team_workspace: {},
    manage_team_workspace: { command: { action: "settings", name: "Taken", icon: "T", description: "" } },
    update_workspace_post: { command: { action: "comment", postId, body: "Hello" } },
    get_workspace_connections: {},
    disconnect_workspace_account: { accountId },
    upload_workspace_file: { url: "https://files.example.invalid/x.pdf" },
    read_workspace_file: { fileId, offset: 0 },
    get_posting_slots: {},
    update_posting_slots: { slots: [] },
    save_posting_slot_scopes: { changes: [{ slots: [] }] },
    get_next_posting_slots: { accountIds: [accountId] },
    list_post_categories: {},
    create_post_category: { name: "Taken" },
    list_inbox_items: {},
    refresh_inbox: {},
    reply_to_inbox_item: { itemId: "tp-item", body: "Hi", idempotencyKey: "tp-ws-reply-key" },
    like_inbox_item: { itemId: "tp-item" },
    record_threads_schedule: {
      handle: "outsider",
      message: "",
      scheduledFor: futureAt(3),
      idempotencyKey: "tp-ws-outsider",
    },
    get_schedule: {},
    show_schedule: {},
    refresh_analytics: {},
    get_analytics_summary: {},
    list_post_analytics: {},
    get_post_analytics: { postIds: [postId] },
    get_account_analytics: {},
    inspect_posts: {},
    lookup_threads: { accountId, action: "profile", username: "threads" },
    list_social_monitors: {},
    manage_social_monitor: { action: "list" },
    lookup_mention_candidates: { accountId, query: "alex", mode: "exact" },
  });

  it("covers every tool that accepts a workspaceId", async () => {
    const tools = await as[OUTSIDER].listTools();
    const scoped = tools
      .filter((tool) => (tool.inputSchema.properties as Record<string, unknown> | undefined)?.workspaceId)
      .map((tool) => tool.name);

    expect(scoped.sort()).toEqual(Object.keys(args()).sort());
  });

  it.each(Object.keys(args()))("%s reports not found and leaks nothing", async (tool) => {
    const result = await as[OUTSIDER].raw(tool, { workspaceId, ...args()[tool] });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toMatch(/(Workspace|File) not found/);
    expect(errorText(result)).toContain('"code":"NOT_FOUND"');
    const serialized = JSON.stringify(result);
    for (const secret of [SECRET, "tp Hidden Brand", "tp-hidden.pdf", "tp hidden caption", OWNER])
      expect(serialized).not.toContain(secret);
  });

  it("left the workspace untouched", async () => {
    expect(await prisma.teamWorkspace.findUniqueOrThrow({ where: { id: workspaceId } })).toMatchObject({
      name: SECRET,
    });
    expect(await prisma.connectedAccount.count({ where: { id: accountId } })).toBe(1);
    expect(await prisma.teamEvent.count({ where: { postId, kind: "comment" } })).toBe(0);
    expect(await prisma.postCategory.count({ where: { workspaceId } })).toBe(0);
    expect(await prisma.threadsScheduleMarker.count({ where: { idempotencyKey: "tp-ws-outsider" } })).toBe(0);
    expect(await prisma.teamFile.count({ where: { workspaceId } })).toBe(1);
  });
});
