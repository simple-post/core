import { CATEGORY_COLORS, createCategorySchema, updateCategorySchema } from "@/lib/categories/constants";
import {
  assertPostCategory,
  createCategory,
  deleteCategory,
  getCategoryWorkspaceId,
  listCategories,
  updateCategory,
} from "@/lib/categories/service";
import { prisma } from "@/lib/prisma";
import { ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    postCategory: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      aggregate: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    post: { groupBy: jest.fn() },
    connectedAccount: { findMany: jest.fn() },
  },
}));
jest.mock("@/lib/workspaces/connections", () => ({ workspaceConnections: jest.fn() }));

const categoryMock = jest.mocked(prisma.postCategory);
const row = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  color: "blue",
  position: 0,
  userId: "u1",
  workspaceId: null,
  ...extra,
});

beforeEach(() => {
  jest.resetAllMocks();
  categoryMock.aggregate.mockResolvedValue({ _max: { position: 2 } } as never);
  categoryMock.create.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => ({
    id: "new",
    ...data,
  })) as never);
});

describe("category schemas", () => {
  it("trims names and limits them to 1..40 characters", () => {
    expect(createCategorySchema.parse({ name: "  News  " }).name).toBe("News");
    expect(createCategorySchema.parse({ name: "a".repeat(40) }).name).toHaveLength(40);
    expect(() => createCategorySchema.parse({ name: "   " })).toThrow();
    expect(() => createCategorySchema.parse({ name: "a".repeat(41) })).toThrow();
  });

  it("restricts colours to the palette and defaults to slate", () => {
    expect(createCategorySchema.parse({ name: "A" }).color).toBe("slate");
    for (const color of CATEGORY_COLORS) expect(createCategorySchema.parse({ name: "A", color }).color).toBe(color);
    expect(() => createCategorySchema.parse({ name: "A", color: "chartreuse" })).toThrow();
  });

  it("requires at least one field to update", () => {
    expect(() => updateCategorySchema.parse({})).toThrow();
    expect(updateCategorySchema.parse({ position: 3 })).toEqual({ position: 3 });
  });
});

describe("createCategory", () => {
  it("creates a Personal category after the last position", async () => {
    categoryMock.findMany.mockResolvedValue([{ id: "a", name: "News" }] as never);
    const created = await createCategory("u1", null, { name: "Tips", color: "teal" });
    expect(categoryMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          userId: "u1",
          workspaceId: null,
          name: "Tips",
          color: "teal",
          position: 3,
          paused: false,
          shuffle: false,
        },
      }),
    );
    expect(created).toMatchObject({ id: "new", name: "Tips", color: "teal", position: 3 });
  });

  it("rejects duplicate names case-insensitively within the scope", async () => {
    categoryMock.findMany.mockResolvedValue([{ id: "a", name: "News" }] as never);
    await expect(createCategory("u1", null, { name: " nEWs " })).rejects.toMatchObject({ statusCode: 409 });
    expect(categoryMock.create).not.toHaveBeenCalled();
  });

  it("allows at most 20 categories per scope", async () => {
    categoryMock.findMany.mockResolvedValue(
      Array.from({ length: 20 }, (_, index) => ({ id: `c${index}`, name: `Category ${index}` })) as never,
    );
    await expect(createCategory("u1", null, { name: "One more" })).rejects.toMatchObject({ statusCode: 400 });
  });

  it("requires a workspace Admin and stores the workspace owner", async () => {
    categoryMock.findMany.mockResolvedValue([] as never);
    jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner", workspaceId: "w1" } as never);
    await createCategory("admin", "w1", { name: "Team" });
    expect(workspaceConnections).toHaveBeenCalledWith("admin", "w1", "connect");
    expect(categoryMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: "owner", workspaceId: "w1" }) }),
    );

    jest.mocked(workspaceConnections).mockRejectedValue(new ForbiddenError());
    await expect(createCategory("editor", "w1", { name: "Nope" })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("updateCategory / deleteCategory", () => {
  it("renames within the scope, ignoring the category's own name", async () => {
    categoryMock.findUnique.mockResolvedValue(row("a", "News") as never);
    categoryMock.findMany.mockResolvedValue([
      { id: "a", name: "News" },
      { id: "b", name: "Tips" },
    ] as never);
    categoryMock.update.mockResolvedValue(row("a", "NEWS") as never);
    await expect(updateCategory("u1", "a", { name: "NEWS" })).resolves.toMatchObject({ name: "NEWS" });
    await expect(updateCategory("u1", "a", { name: "tips" })).rejects.toMatchObject({ statusCode: 409 });
  });

  it("hides other users' Personal categories", async () => {
    categoryMock.findUnique.mockResolvedValue(row("a", "News", { userId: "someone-else" }) as never);
    await expect(updateCategory("u1", "a", { color: "red" })).rejects.toMatchObject({ statusCode: 404 });
    await expect(deleteCategory("u1", "a")).rejects.toMatchObject({ statusCode: 404 });
    expect(categoryMock.update).not.toHaveBeenCalled();
    expect(categoryMock.delete).not.toHaveBeenCalled();
  });

  it("checks Admin rights for workspace categories before deleting", async () => {
    categoryMock.findUnique.mockResolvedValue(row("a", "Team", { workspaceId: "w1", userId: "owner" }) as never);
    jest.mocked(workspaceConnections).mockRejectedValue(new ForbiddenError());
    await expect(deleteCategory("editor", "a")).rejects.toBeInstanceOf(ForbiddenError);
    expect(categoryMock.delete).not.toHaveBeenCalled();

    jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner", workspaceId: "w1" } as never);
    await deleteCategory("admin", "a");
    expect(categoryMock.delete).toHaveBeenCalledWith({ where: { id: "a" } });
  });
});

describe("listCategories", () => {
  it("lists in display order and aggregates post counts", async () => {
    categoryMock.findMany.mockResolvedValue([row("a", "News"), row("b", "Tips", { position: 1 })] as never);
    jest.mocked(prisma.post.groupBy).mockResolvedValue([
      { categoryId: "a", status: "draft", _count: { _all: 2 } },
      { categoryId: "a", status: "pending", _count: { _all: 1 } },
      { categoryId: "a", status: "scheduled", _count: { _all: 3 } },
      { categoryId: "a", status: "published", _count: { _all: 4 } },
    ] as never);
    const categories = await listCategories("u1", null, { includePostCounts: true });
    expect(categoryMock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u1", workspaceId: null } }),
    );
    expect(categories[0]).toEqual({
      id: "a",
      name: "News",
      color: "blue",
      position: 0,
      postCounts: { drafts: 2, scheduled: 4, past: 4, failed: 0 },
    });
    expect(categories[1].postCounts).toEqual({ drafts: 0, scheduled: 0, past: 0, failed: 0 });
  });

  it("omits counts unless asked", async () => {
    categoryMock.findMany.mockResolvedValue([row("a", "News")] as never);
    const categories = await listCategories("u1");
    expect(categories[0]).not.toHaveProperty("postCounts");
    expect(prisma.post.groupBy).not.toHaveBeenCalled();
  });
});

describe("assertPostCategory", () => {
  const accounts = (workspaceIds: Array<string | null>) =>
    jest
      .mocked(prisma.connectedAccount.findMany)
      .mockResolvedValue(workspaceIds.map((workspaceId, index) => ({ id: `a${index}`, workspaceId })) as never);

  it("accepts a Personal category for Personal accounts", async () => {
    accounts([null, null]);
    categoryMock.findUnique.mockResolvedValue(row("c1", "News") as never);
    await expect(assertPostCategory("u1", "c1", ["a0", "a1"])).resolves.toBeNull();
  });

  it("rejects a Personal category on workspace accounts and mixed destinations", async () => {
    accounts(["w1"]);
    jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner", workspaceId: "w1" } as never);
    categoryMock.findUnique.mockResolvedValue(row("c1", "News") as never);
    await expect(assertPostCategory("u1", "c1", ["a0"])).rejects.toMatchObject({ statusCode: 400 });

    accounts([null, "w1"]);
    await expect(assertPostCategory("u1", "c1", ["a0", "a1"])).rejects.toMatchObject({ statusCode: 400 });
  });

  it("rejects a workspace category on Personal accounts and unknown accounts", async () => {
    accounts([null]);
    categoryMock.findUnique.mockResolvedValue(row("c1", "Team", { workspaceId: "w1", userId: "owner" }) as never);
    jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner", workspaceId: "w1" } as never);
    await expect(assertPostCategory("u1", "c1", ["a0"])).rejects.toMatchObject({ statusCode: 400 });

    accounts([]);
    await expect(assertPostCategory("u1", "c1", ["a0"])).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("getCategoryWorkspaceId", () => {
  it("returns the workspace of a category the actor may read", async () => {
    categoryMock.findUnique.mockResolvedValue(row("c1", "A", { userId: "owner", workspaceId: "w1" }) as never);
    jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner", workspaceId: "w1" } as never);
    await expect(getCategoryWorkspaceId("member", "c1")).resolves.toBe("w1");
    categoryMock.findUnique.mockResolvedValue(row("c2", "B") as never);
    await expect(getCategoryWorkspaceId("u1", "c2")).resolves.toBeNull();
  });

  it("does not tell a missing category from another user's or another workspace's", async () => {
    categoryMock.findUnique.mockResolvedValue(null);
    const missing = await getCategoryWorkspaceId("u1", "nope").catch((error: unknown) => error);
    categoryMock.findUnique.mockResolvedValue(row("c3", "C", { userId: "other" }) as never);
    const foreignPersonal = await getCategoryWorkspaceId("u1", "c3").catch((error: unknown) => error);
    categoryMock.findUnique.mockResolvedValue(row("c4", "D", { userId: "other", workspaceId: "w9" }) as never);
    jest.mocked(workspaceConnections).mockRejectedValue(new NotFoundError("Workspace not found"));
    const foreignWorkspace = await getCategoryWorkspaceId("u1", "c4").catch((error: unknown) => error);

    for (const error of [missing, foreignPersonal, foreignWorkspace]) {
      expect(error).toBeInstanceOf(NotFoundError);
      expect((error as Error).message).toBe("Category not found");
    }
  });
});
