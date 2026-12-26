jest.mock("@/lib/youtube/api-access", () => ({
  ...jest.requireActual("@/lib/youtube/api-access"),
  externalPostListFilter: jest.fn(async () => ({})),
  assertSupportedAccounts: jest.fn(),
  assertSupportedPost: jest.fn(),
}));
import {
  commitEditor,
  proposeEdit,
  readEditor,
  startEditor,
  updateEditor,
  validateEditor,
} from "@/lib/mcp/extensions/workspace";
import { listAccounts } from "@/lib/mcp/tools/accounts";
import { createPost } from "@/lib/mcp/tools/posts";
import { executePostUpdate } from "@/lib/posting/update-post";
import { prisma } from "@/lib/prisma";
import { isBigBangEnabled } from "@/lib/scheduling/access";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";

const getPost = jest.fn();
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn().mockImplementation(() => ({ getPostById: getPost })) }));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: jest.fn(async () => []) },
    postEditorSession: {
      count: jest.fn(),
      create: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    userPublishingPreferences: { findUnique: jest.fn() },
    userRepostSettings: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock("@/lib/billing/subscriptions", () => ({ lockUserForQuota: jest.fn() }));
jest.mock("@/lib/utils/storage-lifecycle", () => ({
  assertStorageAvailable: jest.fn(),
  queueStorageDeletion: jest.fn(),
}));
jest.mock("@/lib/posting/update-post", () => ({ executePostUpdate: jest.fn() }));
jest.mock("@/lib/scheduling/access", () => ({ isBigBangEnabled: jest.fn(async () => true) }));
jest.mock("@/lib/mcp/tools/posts", () => ({ createPost: jest.fn(), inspectPosts: jest.fn() }));
jest.mock("@/lib/mcp/tools/accounts", () => ({ listAccounts: jest.fn() }));
jest.mock("@/lib/mcp/tools/schedule", () => ({ getSchedule: jest.fn() }));
jest.mock("@/lib/validation/sdk-validation", () => ({ validatePostForAccounts: jest.fn() }));

const content = {
  message: "Draft",
  accountIds: ["a"],
  media: [],
  thread: [],
  accountOptions: {},
  accountOverrides: {},
  quotePostId: null,
};
const stamp = new Date("2026-09-29T12:00:00Z");
const session = {
  id: "session",
  userId: "owner",
  postId: "post",
  baseUpdatedAt: stamp,
  payload: content,
  proposal: null,
  revision: 4,
  committing: false,
  commitMode: null,
  commitRevision: null,
  commitResult: null,
};
const post = {
  id: "post",
  ...content,
  updatedAt: stamp,
  status: "draft",
  scheduledFor: null,
  repostEnabled: true,
  repostDelayHours: 9,
};
beforeEach(() => {
  jest.clearAllMocks();
  jest
    .mocked(prisma.$transaction)
    .mockImplementation(async (callback: unknown) => (callback as (tx: unknown) => Promise<unknown>)(prisma) as never);
  jest.mocked(prisma.postEditorSession.findFirst).mockResolvedValue({ ...session } as never);
  jest.mocked(prisma.postEditorSession.updateMany).mockResolvedValue({ count: 1 });
  getPost.mockResolvedValue(post);
  jest.mocked(prisma.userRepostSettings.findUnique).mockResolvedValue({ enabled: true, delayHours: 9 } as never);
});
it.each([
  { accounts: ["only"], defaults: [], expected: ["only"] },
  { accounts: ["first", "second"], defaults: [], expected: [] },
  { accounts: ["first", "second"], defaults: ["second", "disconnected"], expected: ["second"] },
])(
  "starts a blank working copy with connected destination defaults ($accounts, $defaults)",
  async ({ accounts, defaults, expected }) => {
    jest
      .mocked(prisma.userPublishingPreferences.findUnique)
      .mockResolvedValue({ timeZone: "UTC", calendarView: "week", defaultAccountIds: defaults } as never);
    jest.mocked(listAccounts).mockResolvedValue({
      accounts: accounts.map((accountId) => ({ accountId })),
    } as Awaited<ReturnType<typeof listAccounts>>);
    jest.mocked(prisma.postEditorSession.count).mockResolvedValue(0);
    jest.mocked(prisma.postEditorSession.create).mockImplementation(
      ({ data }) =>
        Promise.resolve({
          ...data,
          postId: null,
          baseUpdatedAt: null,
          revision: 0,
          committing: false,
          proposal: null,
        }) as never,
    );

    await expect(startEditor("owner")).resolves.toMatchObject({
      kind: "editor",
      status: "new",
      postId: null,
      content: { message: "", accountIds: expected, repost: { enabled: true, delayHours: 9 } },
    });
    expect(getPost).not.toHaveBeenCalled();
    expect(executePostUpdate).not.toHaveBeenCalled();
  },
);

it("rejects an unavailable or foreign session without reading any saved post", async () => {
  jest.mocked(prisma.postEditorSession.findFirst).mockResolvedValue(null);
  await expect(readEditor("other", "session")).rejects.toThrow("unavailable");
  expect(prisma.postEditorSession.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ userId: "other", expiresAt: { gt: expect.any(Date) } }),
    }),
  );
  expect(getPost).not.toHaveBeenCalled();
});
it("rejects a stale scratch revision instead of overwriting it", async () => {
  jest.mocked(prisma.postEditorSession.updateMany).mockResolvedValue({ count: 0 });
  await expect(updateEditor("owner", { sessionId: "session", expectedRevision: 3, content })).rejects.toThrow(
    "changed",
  );
  expect(executePostUpdate).not.toHaveBeenCalled();
});
it("stores proposals separately without changing content or the revision", async () => {
  await proposeEdit("owner", {
    sessionId: "session",
    expectedRevision: 4,
    patch: { message: "Suggestion" },
    explanation: "Shorter",
  });
  const call = jest.mocked(prisma.postEditorSession.updateMany).mock.calls[0][0];
  expect(call?.data).toEqual({ proposal: { patch: { message: "Suggestion" }, explanation: "Shorter", revision: 4 } });
  expect(executePostUpdate).not.toHaveBeenCalled();
});
it("rejects a changed saved post and preserves the working copy", async () => {
  getPost.mockResolvedValue({ ...post, updatedAt: new Date(stamp.getTime() + 1) });
  await expect(commitEditor("owner", { sessionId: "session", expectedRevision: 4, mode: "draft" })).rejects.toThrow(
    "saved post changed",
  );
  expect(executePostUpdate).not.toHaveBeenCalled();
  expect(prisma.postEditorSession.updateMany).toHaveBeenLastCalledWith(
    expect.objectContaining({ data: { committing: false } }),
  );
});
it("saves a new working copy as a draft without publishing it", async () => {
  jest.mocked(prisma.postEditorSession.findFirst).mockResolvedValue({
    ...session,
    postId: null,
    baseUpdatedAt: null,
    payload: { ...content, repost: { enabled: true, delayHours: 9 } },
  } as never);
  jest.mocked(createPost).mockResolvedValue({ post: { id: post.id } } as never);
  jest.mocked(executePostUpdate).mockResolvedValue({ success: true } as never);

  await expect(
    commitEditor("owner", { sessionId: session.id, expectedRevision: 4, mode: "draft" }),
  ).resolves.toMatchObject({
    editor: { postId: post.id, status: "draft", revision: 5 },
  });
  expect(createPost).toHaveBeenCalledWith(
    "owner",
    expect.objectContaining({ postingMode: "draft", idempotencyKey: "editor:session:first-draft" }),
    { enabled: true, delayHours: 9 },
  );
  expect(executePostUpdate).toHaveBeenCalledWith(
    "owner",
    post.id,
    expect.objectContaining({
      postingMode: "draft",
      expectedUpdatedAt: stamp.toISOString(),
      repost: { enabled: true, delayHours: 9 },
    }),
    undefined,
    true,
  );
});

it("returns fitted media without changing the saved working copy or exposing account records", async () => {
  const image = {
    id: "image",
    url: "https://example.com/image.png",
    type: "image" as const,
    filename: "image.png",
    size: 12,
  };
  jest.mocked(validatePostForAccounts).mockImplementationOnce(async ({ media }) => {
    media[0] = { ...image, url: "https://example.com/fitted.jpg" };
    return {
      platforms: [],
      summary: { isValid: true, errors: [], warnings: [] },
      results: [],
      accounts: [{ accessToken: "account-token" }] as never,
    };
  });

  const result = await validateEditor("owner", {
    sessionId: session.id,
    expectedRevision: session.revision,
    mediaPreflight: true,
    imageFit: "crop",
    imageSource: { media: [image], thread: [], accountOptions: {}, accountOverrides: {} },
  });
  expect(result).not.toHaveProperty("accounts");
  expect(result.fittedContent?.media[0].url).toBe("https://example.com/fitted.jpg");
  expect(prisma.postEditorSession.update).not.toHaveBeenCalled();
  expect(executePostUpdate).not.toHaveBeenCalled();
});

it("retains a Reel opt-out in the session but omits it from Story validation and both save steps", async () => {
  const accountOptions = { a: { placement: "story", shareToFeed: false } };
  const publishable = { a: { placement: "story" } };
  jest.mocked(prisma.postEditorSession.findFirst).mockResolvedValue({
    ...session,
    postId: null,
    baseUpdatedAt: null,
    payload: { ...content, accountOptions },
  } as never);
  getPost.mockResolvedValue({ ...post, accountOptions: publishable });
  jest.mocked(validatePostForAccounts).mockResolvedValueOnce({
    platforms: [],
    summary: { isValid: true, errors: [], warnings: [] },
    results: [],
    accounts: [],
  });
  const revision = { sessionId: session.id, expectedRevision: 4 };
  await validateEditor("owner", revision);
  expect(jest.mocked(validatePostForAccounts).mock.calls[0][0].accountOptions).toEqual(publishable);
  jest.mocked(createPost).mockResolvedValue({ post: { id: post.id } } as never);
  jest.mocked(executePostUpdate).mockResolvedValue({ success: true } as never);
  const result = await commitEditor("owner", { ...revision, mode: "draft" });
  expect(jest.mocked(createPost).mock.calls[0][1].accountOptions).toEqual(publishable);
  expect(jest.mocked(executePostUpdate).mock.calls[0][2]).toHaveProperty("accountOptions", publishable);
  expect(result).toMatchObject({ editor: { content: { accountOptions } } });
});

it("persists the successful commit receipt and revision atomically", async () => {
  jest.mocked(executePostUpdate).mockResolvedValue({ success: true } as never);
  const result = await commitEditor("owner", { sessionId: "session", expectedRevision: 4, mode: "draft" });
  expect(prisma.postEditorSession.update).toHaveBeenCalledTimes(1);
  expect(prisma.postEditorSession.update).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ revision: 5, committing: false, commitResult: result }),
    }),
  );
});
it("replays the previous receipt without a second platform action", async () => {
  const receipt = { editor: { revision: 5 }, outcome: { success: true } };
  jest.mocked(prisma.postEditorSession.findFirst).mockResolvedValue({
    ...session,
    revision: 5,
    commitRevision: 4,
    commitMode: JSON.stringify({ mode: "now" }),
    commitResult: receipt,
  } as never);
  await expect(commitEditor("owner", { sessionId: "session", expectedRevision: 4, mode: "now" })).resolves.toEqual(
    receipt,
  );
  expect(executePostUpdate).not.toHaveBeenCalled();
});
it("keeps the claim when publishing may have reached a platform", async () => {
  getPost.mockResolvedValueOnce(post).mockResolvedValue({ ...post, status: "pending" });
  jest.mocked(executePostUpdate).mockRejectedValue(new Error("Connection lost"));
  await expect(commitEditor("owner", { sessionId: "session", expectedRevision: 4, mode: "now" })).rejects.toThrow(
    "do not retry",
  );
  expect(prisma.postEditorSession.updateMany).toHaveBeenCalledTimes(1);
});

describe("advanced fields", () => {
  const advanced = {
    ...content,
    accountIds: ["x", "li"],
    utm: { source: "newsletter", medium: "", campaign: "", content: "", term: "" },
    firstComment: { enabled: true, text: " Link ", delayMinutes: 5 },
    categoryId: "category",
    repeat: { unit: "weeks", interval: 1, count: 3 },
    platformTimes: { x: "2099-01-05T09:00", linkedin: "2099-01-05T11:00" },
    plannedSchedule: { localTime: "2099-01-05T09:00", timeZone: "Asia/Tokyo" },
  };
  const accounts = [
    { id: "x", platform: "x" },
    { id: "li", platform: "linkedin" },
  ];
  beforeEach(() => {
    jest.mocked(isBigBangEnabled).mockResolvedValue(true);
    jest.mocked(executePostUpdate).mockResolvedValue({ success: true } as never);
    jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue(accounts as never);
  });
  const useSession = (payload: unknown) =>
    jest.mocked(prisma.postEditorSession.findFirst).mockResolvedValue({ ...session, payload } as never);
  const submitted = () => jest.mocked(executePostUpdate).mock.calls[0][2] as Record<string, unknown>;

  it("saves them in the shape the web composer submits", async () => {
    useSession(advanced);
    await commitEditor("owner", {
      sessionId: session.id,
      expectedRevision: 4,
      mode: "schedule",
      scheduledLocal: "2099-01-05T09:00",
      timeZone: "Asia/Tokyo",
    });
    expect(submitted()).toMatchObject({
      utm: { source: "newsletter" },
      firstComment: { enabled: true, text: "Link", delayMinutes: 5 },
      categoryId: "category",
      accountSchedules: [
        { accountId: "x", scheduledFor: "2099-01-05T00:00:00.000Z" },
        { accountId: "li", scheduledFor: "2099-01-05T02:00:00.000Z" },
      ],
      // A finite series is created up front. Only an open-ended one keeps a rule.
      repeatRule: null,
    });
    expect(submitted().repeatDates).toHaveLength(2);
    for (const field of ["repeat", "platformTimes"]) expect(submitted()).not.toHaveProperty(field);
  });

  it("leaves stored settings alone when the working copy does not mention them", async () => {
    await commitEditor("owner", { sessionId: session.id, expectedRevision: 4, mode: "draft" });
    for (const field of ["utm", "firstComment", "categoryId", "repeatRule", "accountSchedules"])
      expect(submitted()).not.toHaveProperty(field);
  });

  it("does not schedule repeats when saving a draft", async () => {
    useSession(advanced);
    await commitEditor("owner", { sessionId: session.id, expectedRevision: 4, mode: "draft" });
    expect(submitted()).not.toHaveProperty("repeatDates");
    expect(submitted()).not.toHaveProperty("accountSchedules");
  });

  it("checks the tagged text and the first comment", async () => {
    useSession({ ...advanced, message: "https://example.com" });
    jest.mocked(validatePostForAccounts).mockResolvedValueOnce({
      platforms: [],
      summary: { isValid: true, errors: [], warnings: [] },
      results: [],
      accounts: [],
    });
    await validateEditor("owner", { sessionId: session.id, expectedRevision: 4, mediaPreflight: true });
    expect(validatePostForAccounts).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "https://example.com/?utm_source=newsletter",
        firstComment: expect.objectContaining({ enabled: true }),
      }),
    );
  });

  it("opens a saved post with every setting that would be published", async () => {
    getPost.mockResolvedValue({
      ...post,
      accountIds: ["x", "li"],
      status: "scheduled",
      scheduledFor: new Date("2099-01-05T00:00:00Z"),
      utm: { source: "newsletter" },
      firstCommentEnabled: true,
      firstCommentText: "Link",
      firstCommentDelayMinutes: 5,
      categoryId: "category",
      accountSchedules: [
        { accountId: "x", scheduledFor: new Date("2099-01-05T00:00:00Z") },
        { accountId: "li", scheduledFor: new Date("2099-01-05T02:00:00Z") },
      ],
      accountResults: { x: { success: true } },
    });
    jest
      .mocked(prisma.userPublishingPreferences.findUnique)
      .mockResolvedValue({ timeZone: "Asia/Tokyo", calendarView: "week", defaultAccountIds: [] } as never);
    jest.mocked(listAccounts).mockResolvedValue({ accounts: [] } as never);
    jest.mocked(prisma.postEditorSession.count).mockResolvedValue(0);
    jest
      .mocked(prisma.postEditorSession.create)
      .mockImplementation(({ data }) => Promise.resolve({ ...session, ...data }) as never);
    await expect(startEditor("owner", post.id)).resolves.toMatchObject({
      publishedAccountIds: ["x"],
      content: {
        utm: { source: "newsletter", campaign: "" },
        firstComment: { enabled: true, text: "Link", delayMinutes: 5 },
        categoryId: "category",
        platformTimes: { x: "2099-01-05T09:00", linkedin: "2099-01-05T11:00" },
      },
    });
  });

  it("hides them once access ends", async () => {
    useSession(advanced);
    jest.mocked(isBigBangEnabled).mockResolvedValue(false);
    const { content: visible } = await readEditor("owner", session.id);
    for (const field of ["utm", "firstComment", "categoryId", "repeat", "platformTimes"])
      expect(visible).not.toHaveProperty(field);
  });
});
