import { after, NextRequest } from "next/server";

import { post as sdkPost, PostErrorType } from "@simple-post/sdk";

import { GET as inspiration } from "@/app/api/dashboard/inspiration/route";
import { POST as createPabblyPost } from "@/app/api/v1/integrations/pabbly/posts/route";
import { GET as getProgress, POST as reconcile } from "@/app/api/v1/posts/[id]/reconcile/route";
import { PATCH as retry } from "@/app/api/v1/posts/[id]/route";
import { POST as create } from "@/app/api/v1/posts/route";
import { PostsModel } from "@/lib/db";
import { requireBrowserSession, requireAuth } from "@/lib/middleware/auth";
import { postToAccounts } from "@/lib/posting";
import * as posting from "@/lib/posting";
import { continueRepeats } from "@/lib/posting/continue-repeats";
import { runDurablePublish } from "@/lib/posting/durable-publish";
import { SCHEDULED_PREFLIGHT_VALIDATION_FAILED } from "@/lib/posting/scheduled-preflight-failure";
import { saveSlotChanges, listPostingSlotScopes } from "@/lib/posting-slots/settings";
import { prisma } from "@/lib/prisma";
import { sanitizeForJson } from "@/lib/utils/errors";
import { dispatchPostWebhooks } from "@/lib/webhooks";
import { externalPostListFilter, assertSupportedPost } from "@/lib/youtube/api-access";

import type { Prisma } from "@prisma/client";

// These tests call route handlers directly, outside Next.js's request context.
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), post: jest.fn() }));
jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn(), requireBrowserSession: jest.fn() }));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  ...jest.requireActual("@/lib/security/connected-account-secrets"),
  decryptConnectedAccountSecrets: (account: unknown) => account,
}));
jest.mock("@/lib/oauth/credential-health", () => ({
  refreshConnectedAccountIfNeeded: async (account: unknown) => ({ account }),
  getCredentialIssuesForPublishTime: async () => [],
}));
jest.mock("@/lib/webhooks", () => ({ dispatchPostWebhooks: jest.fn() }));

const userId = "api-review-user";
const pabblyPostsUrl = "http://localhost/api/v1/integrations/pabbly/posts";
const context = (id: string) => ({ params: Promise.resolve({ id }) });
function request(id: string, method: string, body?: unknown) {
  return new NextRequest(`http://localhost/api/v1/posts/${id}${method === "PATCH" ? "" : "/reconcile"}`, {
    method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
}
beforeEach(async () => {
  jest.resetAllMocks();
  delete process.env.SELF_HOSTED;
  await prisma.publishCheckpoint.deleteMany();
  await prisma.publishAttempt.deleteMany();
  await prisma.storageDeletion.deleteMany();
  await prisma.user.deleteMany();
  await prisma.user.create({
    data: {
      id: userId,
      name: "Test",
      email: "api-review@example.com",
      freeTrial: { create: { expiresAt: new Date(Date.now() + 86_400_000) } },
    },
  });
  await prisma.connectedAccount.create({
    data: { id: "account", userId, platform: "x", platformAccountId: "test", accessToken: "unused" },
  });
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: userId } } as never);
});
afterAll(async () => {
  await prisma.$disconnect();
});

it.each(["cli", "api_key", "mcp"])("rejects mixed YouTube creates through REST for %s", async (token) => {
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: userId }, session: { token } } as never);
  await prisma.connectedAccount.create({
    data: { id: "channel", userId, platform: "youtube", platformAccountId: "channel", accessToken: "unused" },
  });
  const response = await create(
    request("", "POST", { accountIds: ["account", "channel"], postingMode: "now", message: "Cross-post" }),
  );
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "YOUTUBE_NOT_SUPPORTED" });
  expect(await prisma.post.count({ where: { userId } })).toBe(0);
  expect(sdkPost).not.toHaveBeenCalled();
});

it("keeps a disconnected channel's upload result out of personal history, counts and API replays", async () => {
  const post = await prisma.post.create({
    data: {
      userId,
      message: "Published video",
      status: "published",
      idempotencyKey: "old-upload",
      accountResults: { oldChannel: { platform: "youtube", postId: "video-id", success: true } },
    },
  });
  const apiPosts = new PostsModel(userId, await externalPostListFilter(userId));
  const counts = await apiPosts.getPostCounts();
  const past = await apiPosts.getPastPosts();
  const webCounts = await new PostsModel(userId).getPostCounts();
  expect(counts.counts.past).toBe(0);
  expect(past.data).toEqual([]);
  expect(webCounts.counts.past).toBe(1);
  await expect(assertSupportedPost(userId, post.id)).rejects.toMatchObject({ code: "YOUTUBE_NOT_SUPPORTED" });
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: userId }, session: { token: "api_key" } } as never);
  const response = await create(
    request("", "POST", {
      accountIds: ["account"],
      postingMode: "draft",
      message: "replay",
      idempotencyKey: "old-upload",
    }),
  );
  expect(response.status).toBe(403);
  expect(JSON.stringify(await response.json())).not.toContain("video-id");
});

it.each([
  ["draft", "draft"],
  ["schedule", "scheduled"],
] as const)("creates and replays a form-encoded %s post", async (postingMode, status) => {
  const message = 'Approved "spring" text\nNew arrivals + 10% off & shipping 🚀';
  const fields = new URLSearchParams({
    message,
    postingMode,
    accountId: "account",
    idempotencyKey: `pabbly:content:${postingMode}:rec123`,
  });
  if (postingMode === "schedule") fields.set("scheduledFor", new Date(Date.now() + 600_000).toISOString());
  const createFromForm = () => createPabblyPost(new NextRequest(pabblyPostsUrl, { method: "POST", body: fields }));

  const first = await createFromForm();
  expect(first.status).toBe(201);
  const { post } = await first.json();
  expect(post).toMatchObject({ message, status, accountIds: ["account"] });

  const replay = await createFromForm();
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ post: { id: post.id }, replayed: true });
  expect(await prisma.post.count({ where: { userId } })).toBe(1);
  expect(sdkPost).not.toHaveBeenCalled();
});

it("keeps JSON and Pabbly form requests on their own routes", async () => {
  const json = { accountIds: ["account"], message: "Existing JSON draft", postingMode: "draft" };
  const jsonRequest = (url: string) =>
    new NextRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(json),
    });
  const form = new URLSearchParams({
    accountId: "account",
    message: "Form draft",
    postingMode: "draft",
    idempotencyKey: "pabbly:legacy-route:1",
  });

  const legacyUrl = "http://localhost/api/v1/posts";
  const legacyForm = await create(new NextRequest(legacyUrl, { method: "POST", body: form }));
  expect(legacyForm.ok).toBe(false);

  const pabblyJson = await createPabblyPost(jsonRequest(pabblyPostsUrl));
  expect(pabblyJson.status).toBe(415);

  const existingJson = await create(jsonRequest(legacyUrl));
  expect(existingJson.status).toBe(201);
  expect(await existingJson.json()).toMatchObject({ post: { status: "draft", message: json.message } });
  expect(await prisma.post.count({ where: { userId } })).toBe(1);
});

it.each([
  [PostErrorType.NO_ERROR, "published", "post.published"],
  [PostErrorType.INVALID_CONTENT, "failed", "post.failed"],
  [PostErrorType.API_ERROR, "failed", null],
] as const)("dispatches the expected webhook after an immediate %s outcome", async (error, status, event) => {
  jest
    .mocked(sdkPost)
    .mockResolvedValue(
      new Map([
        ["x", { error, ...(error === PostErrorType.NO_ERROR ? { id: "posted" } : { message: "Provider error" }) }],
      ]),
    );
  const response = await create(
    new NextRequest("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "Root", accountIds: ["account"], postingMode: "now" }),
    }),
  );
  expect(response.status).toBe(201);
  const saved = await prisma.post.findFirstOrThrow({ where: { userId } });
  expect(saved.status).toBe(status);
  expect(dispatchPostWebhooks).not.toHaveBeenCalled();
  if (!event) {
    expect(after).not.toHaveBeenCalled();
    return;
  }
  expect(after).toHaveBeenCalledTimes(1);
  const [notify] = jest.mocked(after).mock.calls[0];
  if (typeof notify !== "function") throw new Error("Expected an after-response callback");
  await notify();
  expect(dispatchPostWebhooks).toHaveBeenCalledWith(userId, event, expect.objectContaining({ id: saved.id, status }));
});

async function failedPost() {
  return new PostsModel(userId).createPost(
    {
      message: "Root",
      media: [],
      accountIds: ["account"],
      status: "failed",
      scheduledFor: new Date(),
      thread: [{ message: "Reply" }],
    },
    userId,
  );
}

it.each([
  [{ error: "Provider error", stack: "internal" }, { error: "Provider error" }],
  [["legacy detail"], ["legacy detail"]],
  ["legacy detail", "legacy detail"],
] satisfies [Prisma.InputJsonValue, unknown][])(
  "preserves stored error details shape for %j",
  async (stored, expected) => {
    const post = await failedPost();
    await prisma.post.update({ where: { id: post.id }, data: { errorDetails: stored } });
    const read = await new PostsModel(userId).getPostById(post.id);
    expect(read?.errorDetails).toEqual(expected);
  },
);

it("PATCH retries the saved thread ID and publishes only the missing reply", async () => {
  const post = await failedPost();
  jest
    .mocked(sdkPost)
    .mockResolvedValueOnce(new Map([["x", { id: "root", error: PostErrorType.NO_ERROR }]]))
    .mockResolvedValueOnce(new Map([["x", { error: PostErrorType.INVALID_CONTENT, message: "Validation failed" }]]))
    .mockResolvedValueOnce(new Map([["x", { id: "reply", error: PostErrorType.NO_ERROR }]]));
  const first = await postToAccounts(
    userId,
    "Root",
    [],
    ["account"],
    undefined,
    undefined,
    [{ message: "Reply" }],
    undefined,
    undefined,
    { postId: post.id, source: "api" },
  );
  expect(first[0].success).toBe(false);
  // Persist the partial response exactly as the first HTTP attempt does.
  await prisma.post.update({
    where: { id: post.id },
    data: {
      accountResults: sanitizeForJson({ account: first[0] }) as Prisma.InputJsonValue,
      threadResults: sanitizeForJson({ account: first[0].threadResults }) as Prisma.InputJsonValue,
    },
  });
  const response = await retry(
    request(post.id, "PATCH", {
      message: "Root",
      media: [],
      accountIds: ["account"],
      thread: [{ message: "Reply" }],
      postingMode: "now",
    }),
    context(post.id),
  );
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.post.id).toBe(post.id);
  expect(body.post.status).toBe("published");
  expect(jest.mocked(sdkPost).mock.calls.map(([input]) => input.content.text)).toEqual(["Root", "Reply", "Reply"]);
  expect(jest.mocked(sdkPost).mock.calls[2][0].options?.x?.replyToId).toBe("root");
  const progress = await getProgress(request(post.id, "GET"), context(post.id));
  expect(progress.status).toBe(200);
  const saved = await progress.json();
  expect(
    saved.checkpoints.map((c: { state: string; result: { postId: string } }) => [c.state, c.result.postId]),
  ).toEqual([
    ["succeeded", "root"],
    ["succeeded", "reply"],
  ]);
  const again = await retry(
    request(post.id, "PATCH", {
      message: "Root",
      media: [],
      accountIds: ["account"],
      postingMode: "now",
    }),
    context(post.id),
  );
  expect(again.status).toBe(400);
  expect(sdkPost).toHaveBeenCalledTimes(3);
});

it.each(["extra-account", "legacy-unknown"])("PATCH rejects %s retries before platform I/O", async (kind) => {
  const post = await failedPost();
  const response = await retry(
    request(post.id, "PATCH", {
      message: "Root",
      media: [],
      accountIds: kind === "extra-account" ? ["account", "new-account"] : ["account"],
      postingMode: "now",
    }),
    context(post.id),
  );
  expect(response.status).toBe(400);
  expect(await response.text()).toContain(
    kind === "extra-account" ? "cannot add accounts" : "no durable publishing record",
  );
  expect(sdkPost).not.toHaveBeenCalled();
});

const scheduledValidationError =
  "Scheduled post failed validation: Instagram invalidated this connection. Reconnect the account before publishing.";
const legacyValidationDetails = {
  error: scheduledValidationError,
  stack: `ValidationError: ${scheduledValidationError}\n    at publishScheduledPost`,
};
const markedValidationDetails = { error: scheduledValidationError, code: SCHEDULED_PREFLIGHT_VALIDATION_FAILED };

it.each([
  ["new", markedValidationDetails],
  ["legacy", legacyValidationDetails],
] as const)("PATCH retries a %s scheduled validation failure on the original post", async (_kind, errorDetails) => {
  const post = await failedPost();
  await prisma.post.update({
    where: { id: post.id },
    data: { errorMessage: scheduledValidationError, errorDetails },
  });
  jest
    .mocked(sdkPost)
    .mockResolvedValueOnce(new Map([["x", { id: "root", error: PostErrorType.NO_ERROR }]]))
    .mockResolvedValueOnce(new Map([["x", { id: "reply", error: PostErrorType.NO_ERROR }]]));

  const response = await retry(
    request(post.id, "PATCH", {
      message: "Root",
      media: [],
      accountIds: ["account"],
      thread: [{ message: "Reply" }],
      postingMode: "now",
    }),
    context(post.id),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ post: { id: post.id, status: "published" } });
  expect(await prisma.post.count({ where: { userId } })).toBe(1);
  expect(sdkPost).toHaveBeenCalledTimes(2);
});

it.each(["earlier publish attempt", "unverified legacy error"])(
  "PATCH keeps the duplicate guard after a scheduled validation failure with an %s",
  async (kind) => {
    const post = await failedPost();
    await prisma.post.update({
      where: { id: post.id },
      data: {
        errorMessage: scheduledValidationError,
        errorDetails:
          kind === "earlier publish attempt" ? markedValidationDetails : { error: scheduledValidationError },
      },
    });
    if (kind === "earlier publish attempt") {
      await prisma.publishAttempt.create({ data: { postId: post.id, platform: "x", accountId: "account" } });
    }

    const response = await retry(
      request(post.id, "PATCH", {
        message: "Root",
        media: [],
        accountIds: ["account"],
        postingMode: "now",
      }),
      context(post.id),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("no durable publishing record");
    expect(sdkPost).not.toHaveBeenCalled();
  },
);

it("HTTP reconciliation enforces owner, explicit confirmation, and current version without publishing", async () => {
  const post = await failedPost();
  await runDurablePublish(
    { postId: post.id, accountId: "account", platform: "x", operation: "post", segment: 0, fingerprint: "uncertain" },
    async () => {
      throw new Error("lost response");
    },
  );
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "other-user" } } as never);
  const forbidden = await getProgress(request(post.id, "GET"), context(post.id));
  expect(forbidden.status).toBe(404);
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: userId } } as never);
  const response = await getProgress(request(post.id, "GET"), context(post.id));
  const { checkpoints } = await response.json();
  const input = {
    accountId: "account",
    operation: "post",
    segment: 0,
    updatedAt: checkpoints[0].updatedAt,
    confirmed: true,
    outcome: "published",
    platformPostId: "observed-root",
    postUrl: "https://x.com/test/status/123",
  };
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "other-user" } } as never);
  const forbiddenWrite = await reconcile(request(post.id, "POST", input), context(post.id));
  expect(forbiddenWrite.status).toBe(404);
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: userId } } as never);
  const unconfirmed = await reconcile(request(post.id, "POST", { ...input, confirmed: false }), context(post.id));
  expect(unconfirmed.status).toBe(400);
  const stale = await reconcile(
    request(post.id, "POST", { ...input, updatedAt: new Date(0).toISOString() }),
    context(post.id),
  );
  expect(stale.status).toBe(409);
  const accepted = await reconcile(request(post.id, "POST", input), context(post.id));
  expect(accepted.status).toBe(200);
  const repeated = await reconcile(request(post.id, "POST", input), context(post.id));
  expect(repeated.status).toBe(409);
  expect(sdkPost).not.toHaveBeenCalled();
  expect(await prisma.publishAttempt.count()).toBe(1);
});

it.each(["create", "edit"])(
  "%s reports a server failure after platform acceptance as an uncertain 5xx outcome",
  async (mode) => {
    jest.mocked(sdkPost).mockResolvedValue(new Map([["x", { id: "accepted", error: PostErrorType.NO_ERROR }]]));
    const summary = jest.spyOn(posting, "getPostingSummary").mockImplementationOnce(() => {
      throw new Error("Finalization interrupted after publishing");
    });
    try {
      const body = { message: "Root", media: [], accountIds: ["account"], postingMode: "now" };
      const post =
        mode === "edit"
          ? await new PostsModel(userId).createPost(
              { message: "Root", media: [], accountIds: ["account"], status: "draft", scheduledFor: new Date() },
              userId,
            )
          : null;
      const response = post
        ? await retry(request(post.id, "PATCH", body), context(post.id))
        : await create(
            new NextRequest("http://localhost/api/v1/posts", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
          );
      expect(response.status).toBe(500);
      expect(await response.text()).toContain("Check Posts before retrying");
      expect(sdkPost).toHaveBeenCalledTimes(1);
      const saved = await prisma.post.findFirstOrThrow({ where: { userId } });
      expect(saved.status).toBe("failed");
      if (mode === "create") expect(saved.errorDetails).toBeNull();
      expect(after).not.toHaveBeenCalled();
      expect(dispatchPostWebhooks).not.toHaveBeenCalled();
      expect(await prisma.publishCheckpoint.count({ where: { postId: saved.id } })).toBe(1);
    } finally {
      summary.mockRestore();
    }
  },
);

it("gates recycling, hides recent copies and schedules a recycled draft as independent posts", async () => {
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: userId } } as never);
  const suggestions = () => inspiration(new NextRequest("http://localhost/api/dashboard/inspiration"));
  const publishedAt = new Date(Date.now() - 65 * 86_400_000);
  const original = await prisma.post.create({
    data: { userId, message: "Original", publishedAt, status: "published" },
  });
  await prisma.post.createMany({
    data: [
      { userId, message: "Recent", publishedAt: new Date(), status: "published" },
      { userId, message: "Manual copy", publishedAt, status: "published" },
      { userId, message: "manual copy ", publishedAt: new Date(), status: "published" },
      { userId, message: "Auto", publishedAt, repostedAt: new Date(), status: "published" },
    ],
  });
  const body = { accountIds: ["account"], message: "Edited copy", postingMode: "draft", recycledFromId: original.id };
  const [scheduledFor, ...repeatDates] = [1, 8, 15].map((day) => new Date(Date.now() + day * 86_400_000).toISOString());
  const schedule = {
    message: body.message,
    accountIds: body.accountIds,
    scheduledFor,
    repeatDates,
    postingMode: "schedule",
  };
  const hidden = await suggestions();
  expect(hidden.status).toBe(403);
  const deniedCopy = await create(request("", "POST", body));
  expect(deniedCopy.status).toBe(403);
  const deniedSeries = await create(request("", "POST", schedule));
  expect(deniedSeries.status).toBe(403);
  await prisma.userFeature.create({ data: { userId, feature: "BIGBANG" } });
  const result = await suggestions();
  expect(await result.json()).toEqual({ posts: [expect.objectContaining({ id: original.id })] });
  const draft = await create(request("", "POST", body));
  const { post } = await draft.json();
  expect(post.status).toBe("draft");
  const refreshed = await suggestions();
  expect(await refreshed.json()).toEqual({ posts: [] });
  const response = await retry(request(post.id, "PATCH", schedule), context(post.id));
  expect(response.status).toBe(200);
  const copies = await prisma.post.findMany({
    where: { userId, recycledFromId: original.id },
    orderBy: { scheduledFor: "asc" },
  });
  expect(copies.map((p) => p.scheduledFor?.toISOString())).toEqual([scheduledFor, ...repeatDates]);
  expect(copies.every((p) => p.status === "scheduled" && p.message === body.message)).toBe(true);
  expect(await prisma.post.findUnique({ where: { id: original.id } })).toEqual(original);
});

it("validates repeat dates and rolls back the full series on trial exhaustion", async () => {
  await prisma.userFeature.create({ data: { userId, feature: "BIGBANG" } });
  const [scheduledFor, ...repeatDates] = Array.from({ length: 52 }, (_, i) =>
    new Date(Date.now() + (i + 1) * 86_400_000).toISOString(),
  );
  const schedule = {
    message: "Recurring",
    accountIds: ["account"],
    scheduledFor,
    repeatDates,
    postingMode: "schedule",
  };
  const invalid = await create(request("", "POST", { ...schedule, repeatDates: [scheduledFor] }));
  expect(invalid.status).toBe(400);
  const response = await create(request("", "POST", schedule));
  expect([402, 403]).toContain(response.status);
  expect(await prisma.post.count({ where: { userId } })).toBe(0);
});

it("moves slots between scopes atomically and rejects an inaccessible account", async () => {
  const { id: categoryId } = await prisma.postCategory.create({ data: { userId, name: "Updates", color: "blue" } });
  const slots = [{ time: "10:00", weekdays: [1, 3] }];
  await saveSlotChanges(userId, null, [{ slots }, { categoryId, slots }]);
  await expect(saveSlotChanges(userId, null, [{ slots: [] }, { accountId: "unavailable", slots }])).rejects.toThrow();
  expect(await listPostingSlotScopes(userId, null)).toHaveLength(2);
  await saveSlotChanges(userId, null, [{ slots: [] }, { categoryId, accountId: "account", slots }]);
  expect(await listPostingSlotScopes(userId, null)).toEqual([
    { categoryId, accountId: null, slots },
    { categoryId, accountId: "account", slots },
  ]);
});
it("advances an open-ended schedule exactly once under concurrent scheduler runs and permits cancellation", async () => {
  const repeatRule = { unit: "months", interval: 1, anchorDay: 31, count: null, timeZone: "UTC" };
  const body = {
    accountIds: ["account"],
    message: "Monthly",
    scheduledFor: "2030-01-31T12:00:00.000Z",
    postingMode: "schedule",
    repeatRule,
  };
  const denied = await create(request("", "POST", body));
  expect(denied.status).toBe(403);
  await prisma.userFeature.create({ data: { userId, feature: "BIGBANG" } });
  await prisma.complimentaryAccess.create({ data: { userId, planKey: "pro", expiresAt: new Date("2040-01-01") } });
  const response = await create(request("", "POST", body));
  expect(response.status).toBe(201);
  const { post } = await response.json();
  await prisma.post.update({ where: { id: post.id }, data: { status: "published", publishedAt: new Date() } });
  await Promise.all([continueRepeats(), continueRepeats()]);
  const next = await prisma.post.findMany({ where: { userId, status: "scheduled" } });
  expect(next).toHaveLength(1);
  expect(next[0]).toMatchObject({
    repeatRule,
    scheduledFor: new Date("2030-02-28T12:00:00Z"),
    recycledFromId: post.id,
  });
  const canceled = await retry(
    request(next[0].id, "PATCH", { ...body, scheduledFor: next[0].scheduledFor, repeatRule: null }),
    context(next[0].id),
  );
  expect(canceled.status).toBe(200);
  expect(await prisma.post.findFirst({ where: { id: next[0].id } })).toMatchObject({ repeatRule: null });
});

it("purges disconnected YouTube receipts and checkpoints without removing another network's post", async () => {
  await prisma.connectedAccount.create({
    data: { id: "chan", userId, platform: "youtube", platformAccountId: "native", accessToken: "unused" },
  });
  const account = { success: true, platform: "x", postId: "keep" };
  const post = await prisma.post.create({
    data: {
      userId,
      message: "Authored content",
      status: "published",
      accounts: { connect: [{ id: "account" }, { id: "chan" }] },
      accountResults: { account, chan: { platform: "youtube", postId: "private-video" } },
      accountOptions: { chan: { privacyStatus: "private" } },
      errorDetails: { response: "private-video" },
    },
  });
  await prisma.publishCheckpoint.create({
    data: {
      accountId: "chan",
      postId: post.id,
      operation: "post",
      segment: 0,
      fingerprint: "test",
      state: "done",
      result: { id: "private-video" },
    },
  });
  await prisma.connectedAccount.delete({ where: { id: "chan" } });
  const saved = await prisma.post.findUniqueOrThrow({ where: { id: post.id } });
  expect(saved.accountResults).toEqual({ account });
  expect(saved.message).toBe("Authored content");
  expect(JSON.stringify(saved)).not.toContain("private-video");
  expect(await prisma.publishCheckpoint.count({ where: { accountId: "chan" } })).toBe(0);
});

it("purges YouTube on pending deletion requests independently of the manual billing queue", async () => {
  const { purgeRequestedYouTubeData } = await import("@/lib/youtube/retention");
  await prisma.connectedAccount.create({
    data: { id: "chan", userId, platform: "youtube", platformAccountId: "native", accessToken: "unused" },
  });
  const request = await prisma.accountDeletionRequest.create({ data: { userId } });
  await purgeRequestedYouTubeData(new Date(request.requestedAt.getTime() + 86_400_000));
  expect(await prisma.connectedAccount.findMany({ where: { userId }, select: { id: true } })).toEqual([
    { id: "account" },
  ]);
});
