import { NextRequest } from "next/server";

import { GET, PUT } from "@/app/api/dashboard/posts/[id]/note/route";
import { prisma } from "@/lib/prisma";

const owner = "note-test-a";
const viewer = "note-test-b";
let mockUser = owner;
jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: async () => ({ user: { id: mockUser } }) }));
jest.mock("@/lib/billing/subscriptions", () => ({ assertActiveSubscription: jest.fn() }));
jest.mock("@/lib/features", () => ({ hasFeature: async () => true }));

const clean = async () => prisma.user.deleteMany({ where: { id: { in: [owner, viewer] } } });
beforeEach(async () => {
  mockUser = owner;
  await clean();
  await prisma.user.createMany({
    data: [owner, viewer].map((id) => ({ id, name: id, email: id + "@example.invalid", emailVerified: true })),
  });
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

function note(id: string, workspace?: string) {
  const url = "http://localhost/api/dashboard/posts/" + id + "/note" + (workspace ? "?workspace=" + workspace : "");
  const ctx = { params: Promise.resolve({ id }) };
  return {
    read: () => GET(new NextRequest(url), ctx),
    save: (body: string, version: string | null = null) =>
      PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify({ body, version }) }), ctx),
  };
}
it("keeps notes private, prevents lost updates, and never modifies a scheduled post", async () => {
  const post = await prisma.post.create({ data: { userId: owner, message: "Public", status: "scheduled" } });
  const api = note(post.id);
  const attempts = await Promise.all([api.save("one"), api.save("two")]);
  expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
  const saved = await api.read();
  const { version } = await saved.json();
  mockUser = viewer;
  const denied = await api.read();
  expect(denied.status).toBe(404);
  mockUser = owner;
  const changed = await api.save("new", version);
  const stale = await api.save("stale", version);
  expect(stale.status).toBe(409);
  const current = await changed.json();
  const removed = await api.save("", current.version);
  expect(removed.status).toBe(200);
  expect(await prisma.post.findUnique({ where: { id: post.id } })).toEqual(post);
  expect(await prisma.postNote.count({ where: { postId: post.id } })).toBe(0);
  await api.save("cascades");
  await prisma.post.delete({ where: { id: post.id } });
  expect(await prisma.postNote.count({ where: { postId: post.id } })).toBe(0);
});
it("restricts team notes to the correct workspace and prevents viewer edits", async () => {
  const workspace = await prisma.teamWorkspace.create({
    data: {
      name: "Test",
      icon: "T",
      description: "",
      creatorId: owner,
      members: {
        create: [
          { userId: owner, role: "Admin", approver: true },
          { userId: viewer, role: "Viewer", approver: false },
        ],
      },
      states: { create: { kind: "draft", name: "Draft", position: 1 } },
    },
    include: { states: true },
  });
  const post = await prisma.teamPost.create({
    data: { workspaceId: workspace.id, stateId: workspace.states[0].id, title: "Test", variants: [] },
  });
  const api = note(post.id, workspace.id);
  const saved = await api.save("Team");
  expect(saved.status).toBe(200);
  mockUser = viewer;
  const read = await api.read();
  expect(await read.json()).toMatchObject({ body: "Team" });
  const denied = await api.save("edit");
  expect(denied.status).toBe(403);
  const personal = await note(post.id).read();
  expect(personal.status).toBe(404);
  expect(await prisma.teamPost.findUnique({ where: { id: post.id } })).toEqual(post);
});
