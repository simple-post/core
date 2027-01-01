import { postingLogger } from "@/lib/logger";
import type { PostingResult } from "@/lib/posting";
import { deferPostRetry, getDeferredAccountIds, mergeDeferredFailures } from "@/lib/posting/defer-post-retry";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({ prisma: { post: { update: jest.fn() } } }));
const update = jest.mocked(prisma.post.update);
const failure: PostingResult = {
  accountId: "tiktok",
  platform: "tiktok",
  success: false,
  error: "PUBLISH_REJECTED",
  details: { phase: "status", status: "FAILED", code: "photo_pull_failed", publishId: "failed-job" },
};
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers().setSystemTime(new Date("2026-10-29T14:00:00Z"));
});
afterEach(() => jest.useRealTimers());

it("queues only the pending Threads destination and retains unrelated failures", async () => {
  const pending: PostingResult = {
    accountId: "threads",
    platform: "threads",
    success: false,
    error: "PREPARATION_ERROR",
    details: {
      code: "threads_video_processing",
      stage: "wait_parent",
      parentContainerId: "container",
      childContainerIds: [],
      status: "IN_PROGRESS",
      nextCheckAt: Date.now() + 50_000,
      processingDeadlineAt: Date.now() + 300_000,
    },
  };
  const unknown: PostingResult = {
    accountId: "other",
    platform: "x",
    success: false,
    error: "PUBLISH_OUTCOME_UNKNOWN",
  };
  expect(await deferPostRetry("original", [pending, unknown], {}, {})).toBe(true);
  const data = update.mock.calls.at(-1)![0].data;
  expect(data.scheduledFor).toEqual(new Date(Date.now() + 50_000));
  expect(getDeferredAccountIds(data.errorDetails)).toEqual(new Set(["threads"]));
  expect(mergeDeferredFailures(data.errorDetails, [{ ...pending, success: true }])).toEqual([unknown]);
  // A terminal timeout keeps diagnostics but never queues a fresh container.
  const timedOut = { ...pending, details: { status: "IN_PROGRESS", parentContainerId: "container" } };
  expect(await deferPostRetry("original", [timedOut], {}, {}, false, data.errorDetails)).toBe(false);
  expect(update).toHaveBeenCalledTimes(1);
});

it("retries the original three times at the existing one-minute interval, preserving successes, then stops", async () => {
  let errorDetails: unknown;
  const accountResults = { instagram: { success: true, postId: "published" }, tiktok: { success: false } };
  const threads = { instagram: [{ index: 0, success: true }] };
  for (let index = 0; index < 3; index += 1) {
    expect(await deferPostRetry("original", [failure], accountResults, threads, false, errorDetails)).toBe(true);
    const data = update.mock.calls.at(-1)![0].data;
    expect(update.mock.calls.at(-1)![0].where).toEqual({ id: "original" });
    expect(data).toMatchObject({
      status: "scheduled",
      scheduledFor: new Date(Date.now() + 60_000),
      accountResults,
      threadResults: threads,
      errorDetails: { tiktokProcessingRetryCount: index + 1, failedPlatforms: [failure] },
    });
    errorDetails = data.errorDetails;
  }
  expect(await deferPostRetry("original", [failure], accountResults, threads, false, errorDetails)).toBe(false);
  expect(update).toHaveBeenCalledTimes(3);
});

it("retains the processing retry budget across intervening minute limits", async () => {
  const limited = { ...failure, error: "LOCAL_RATE_LIMIT", details: undefined };
  expect(await deferPostRetry("original", [limited], {}, {}, true, { tiktokProcessingRetryCount: 2 })).toBe(true);
  const data = update.mock.calls.at(-1)![0].data;
  expect(data).toMatchObject({
    tiktokRetryApproved: true,
    scheduledFor: new Date(Date.now() + 60_000),
    errorDetails: { tiktokProcessingRetryCount: 2 },
  });
  expect(await deferPostRetry("original", [failure], {}, {}, false, data.errorDetails)).toBe(true);
  expect(update.mock.calls.at(-1)![0].data.errorDetails).toMatchObject({ tiktokProcessingRetryCount: 3 });
});

it.each(["photo_pull_failed", "video_pull_failed", "internal"])("queues a confirmed transient %s", async (code) => {
  expect(
    await deferPostRetry("original", [{ ...failure, details: { phase: "status", status: "FAILED", code } }], {}, {}),
  ).toBe(true);
});

it.each([
  { ...failure, error: "API_ERROR" },
  { ...failure, error: "PUBLISH_OUTCOME_UNKNOWN" },
  { ...failure, details: { phase: "init", code: "photo_pull_failed" } },
  { ...failure, details: { phase: "status", status: "PROCESSING_DOWNLOAD", code: "photo_pull_failed" } },
  { ...failure, details: { phase: "status", status: "FAILED", code: "spam_risk" } },
  { ...failure, details: { phase: "status", status: "FAILED", code: "picture_size_check_failed" } },
  { ...failure, platform: "instagram" },
  { ...failure, error: "PREPARATION_ERROR", details: { code: "image_invalid" } },
  { ...failure, error: "PREPARATION_ERROR", details: undefined },
  { ...failure, error: "PUBLISH_OUTCOME_UNKNOWN", details: { code: "media_unavailable" } },
  { ...failure, platform: "facebook", error: "PREPARATION_ERROR", details: { code: "media_unavailable" } },
])("does not automatically retry an unsafe or permanent failure: %j", async (result) => {
  expect(await deferPostRetry("original", [result], {}, {})).toBe(false);
  expect(update).not.toHaveBeenCalled();
});

it("does not hide an uncertain destination behind a transient TikTok failure", async () => {
  expect(
    await deferPostRetry(
      "original",
      [failure, { ...failure, accountId: "other", error: "PUBLISH_OUTCOME_UNKNOWN" }],
      {},
      {},
    ),
  ).toBe(false);
  expect(await deferPostRetry("original", [], {}, {})).toBe(false);
  expect(update).not.toHaveBeenCalled();
});

const instagramFailure: PostingResult = {
  accountId: "instagram",
  platform: "instagram",
  success: false,
  error: "PREPARATION_ERROR",
  details: { phase: "processing", statusCode: "ERROR", status: "ERROR", containerId: "failed-container" },
};

it.each(["ERROR", "EXPIRED"])(
  "bounds retries of Instagram's terminal %s state while preserving published targets",
  async (statusCode) => {
    const result = {
      ...instagramFailure,
      details: { phase: "processing", statusCode, containerId: "failed-container" },
    };
    const accountResults = { x: { success: true, postId: "already-published" }, instagram: { success: false } };
    const threads = { x: [{ index: 0, success: true, postId: "already-published" }] };
    let errorDetails: unknown = { diagnostic: "keep" };
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(await deferPostRetry("original", [result], accountResults, threads, false, errorDetails)).toBe(true);
      const data = update.mock.calls.at(-1)![0].data;
      expect(data).toMatchObject({
        status: "scheduled",
        scheduledFor: new Date(Date.now() + 60_000),
        errorMessage: `Instagram could not process the media. Retry ${attempt} of 3 is scheduled in one minute.`,
        errorDetails: { diagnostic: "keep", instagramProcessingRetryCount: attempt, failedPlatforms: [result] },
        accountResults,
        threadResults: threads,
      });
      errorDetails = data.errorDetails;
    }
    expect(await deferPostRetry("original", [result], accountResults, threads, false, errorDetails)).toBe(false);
    expect(update).toHaveBeenCalledTimes(3);
  },
);

it("retains independent retry budgets for a mixed Instagram and TikTok post", async () => {
  expect(
    await deferPostRetry("original", [failure, instagramFailure], {}, {}, false, {
      tiktokProcessingRetryCount: 2,
      instagramProcessingRetryCount: 1,
    }),
  ).toBe(true);
  const details = update.mock.calls.at(-1)![0].data.errorDetails;
  expect(details).toMatchObject({ tiktokProcessingRetryCount: 3, instagramProcessingRetryCount: 2 });
  const limited = { ...failure, error: "LOCAL_RATE_LIMIT", details: undefined };
  expect(await deferPostRetry("original", [limited, instagramFailure], {}, {}, false, details)).toBe(true);
  expect(update.mock.calls.at(-1)![0].data.errorDetails).toMatchObject({
    tiktokProcessingRetryCount: 3,
    instagramProcessingRetryCount: 3,
  });
  expect(await deferPostRetry("original", [failure, instagramFailure], {}, {}, false, details)).toBe(false);
  expect(update).toHaveBeenCalledTimes(2);
});

it.each([
  { ...instagramFailure, error: "API_ERROR" },
  { ...instagramFailure, error: "PUBLISH_OUTCOME_UNKNOWN" },
  { ...instagramFailure, error: "CREDENTIALS_ERROR" },
  { ...instagramFailure, platform: "facebook" },
  { ...instagramFailure, details: undefined },
  { ...instagramFailure, details: { phase: "processing", containerId: "container" } },
  { ...instagramFailure, details: { phase: "processing", statusCode: "IN_PROGRESS", containerId: "container" } },
  { ...instagramFailure, details: { phase: "publish", statusCode: "ERROR", containerId: "container" } },
  { ...instagramFailure, details: { phase: "create_media", statusCode: "ERROR", containerId: "container" } },
  { ...instagramFailure, details: { phase: "processing", statusCode: "ERROR" } },
  { ...instagramFailure, details: { phase: "processing", statusCode: "ERROR", containerId: "" } },
  { ...instagramFailure, details: { phase: "processing", httpStatus: 400, error: { code: 100 } } },
])("does not requeue unsupported or uncertain Instagram failures: %j", async (result) => {
  expect(await deferPostRetry("original", [result], {}, {})).toBe(false);
  expect(update).not.toHaveBeenCalled();
});

it("does not hide another destination's permanent or uncertain failure behind Instagram retries", async () => {
  for (const error of ["PUBLISH_OUTCOME_UNKNOWN", "INVALID_CONTENT", "CREDENTIALS_ERROR"]) {
    expect(await deferPostRetry("original", [instagramFailure, { ...failure, error }], {}, {})).toBe(false);
  }
  expect(await deferPostRetry("original", [{ ...instagramFailure, success: true }], {}, {})).toBe(false);
  expect(update).not.toHaveBeenCalled();
});

const timeout = { ...instagramFailure, details: { phase: "create_media", networkCode: "ECONNABORTED" } };

it.each([timeout, { ...instagramFailure, details: { phase: "create_carousel", httpStatus: 503 } }])(
  "backs off container creation after immediate retries are exhausted: %j",
  async (result) => {
    let details: unknown;
    for (const [index, minutes] of [1, 5, 15].entries()) {
      expect(await deferPostRetry("original", [result], {}, {}, false, details)).toBe(true);
      const data = update.mock.calls.at(-1)![0].data;
      expect(data.scheduledFor).toEqual(new Date(Date.now() + minutes * 60_000));
      expect(data.errorMessage).toContain(minutes === 1 ? "one minute" : `${minutes} minutes`);
      expect(data.errorDetails).toMatchObject({
        instagramProcessingRetryCount: index + 1,
        retryAccountIds: ["instagram"],
      });
      details = data.errorDetails;
      jest.advanceTimersByTime(minutes * 60_000);
    }
    expect(await deferPostRetry("original", [result], {}, {}, false, details)).toBe(false);
    expect(update).toHaveBeenCalledTimes(3);
  },
);

it.each([
  { phase: "publish", networkCode: "ECONNABORTED" },
  { phase: "processing", httpStatus: 500 },
  { phase: "create_media", httpStatus: 400, networkCode: "ECONNRESET" },
  { phase: "create_media", httpStatus: 500, error: { is_transient: false } },
  { phase: "create_carousel", httpStatus: 401 },
  { networkCode: "ETIMEDOUT" },
])("rejects uncertain or permanent errors: %j", async (details) => {
  expect(await deferPostRetry("original", [{ ...timeout, details }], {}, {})).toBe(false);
  expect(update).not.toHaveBeenCalled();
});

it("keeps the original Instagram deadline when a faster destination finishes", async () => {
  const due = Date.now() + 300_000;
  expect(
    await deferPostRetry("original", [timeout, failure], {}, {}, false, { instagramProcessingRetryCount: 1 }),
  ).toBe(true);
  const first = update.mock.calls.at(-1)![0].data;
  expect(first.scheduledFor).toEqual(new Date(Date.now() + 60_000));
  expect(getDeferredAccountIds(first.errorDetails)).toEqual(new Set(["tiktok"]));
  jest.advanceTimersByTime(60_000);
  expect(await deferPostRetry("original", [{ ...failure, success: true }], {}, {}, false, first.errorDetails)).toBe(
    true,
  );
  const next = update.mock.calls.at(-1)![0].data;
  expect(next.scheduledFor).toEqual(new Date(due));
  expect(next.errorDetails).toMatchObject({
    instagramProcessingRetryCount: 2,
    failedPlatforms: [timeout],
    retryAccountIds: ["instagram"],
  });
});

it("checks Threads first without replaying Instagram or an uncertain destination", async () => {
  const pending = {
    ...timeout,
    accountId: "threads",
    platform: "threads",
    details: {
      code: "threads_video_processing",
      stage: "wait_parent",
      parentContainerId: "container",
      childContainerIds: [],
      nextCheckAt: Date.now() + 50_000,
      processingDeadlineAt: Date.now() + 300_000,
    },
  };
  const unknown = { ...timeout, accountId: "other", error: "PUBLISH_OUTCOME_UNKNOWN" };
  const due = Date.now() + 60_000;
  expect(await deferPostRetry("original", [pending, timeout, unknown], {}, {})).toBe(true);
  const first = update.mock.calls.at(-1)![0].data;
  expect(getDeferredAccountIds(first.errorDetails)).toEqual(new Set(["threads"]));
  jest.advanceTimersByTime(50_000);
  expect(await deferPostRetry("original", [{ ...pending, success: true }], {}, {}, false, first.errorDetails)).toBe(
    true,
  );
  const next = update.mock.calls.at(-1)![0].data;
  expect(next.scheduledFor).toEqual(new Date(due));
  expect(getDeferredAccountIds(next.errorDetails)).toEqual(new Set(["instagram"]));
  expect(mergeDeferredFailures(next.errorDetails, [{ ...timeout, success: true }])).toEqual([unknown]);
});

describe("Meta media download recovery", () => {
  const provider = { code: -2, error_subcode: 2_207_003, is_transient: false };
  const instagram = { ...instagramFailure, details: { phase: "create_media", httpStatus: 400, error: provider } };
  const threads = {
    ...instagram,
    accountId: "th",
    platform: "threads",
    details: { stage: "create_child", httpStatus: 400, error: { ...provider, code: 1 } },
  };
  const report = { userId: "u", source: "scheduler" as const, accounts: [{ id: "th", username: "studio" }] };

  it("retries only the failed destinations, preserves partial successes and stops after three retries", async () => {
    const ok = { accountId: "published", platform: "facebook", success: true, postId: "live" };
    const segments = { th: [{ index: 0, success: true, postId: "root" }] };
    let previous: unknown;
    const log = jest.spyOn(postingLogger, "error").mockImplementation(() => {});
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        expect(
          await deferPostRetry("p", [instagram, threads, ok], { published: ok }, segments, false, previous, { report }),
        ).toBe(true);
        const data = update.mock.calls.at(-1)![0].data;
        expect(data).toMatchObject({
          status: "scheduled",
          scheduledFor: new Date(Date.now() + 60_000),
          accountResults: { published: ok },
          threadResults: segments,
          errorDetails: { retryAccountIds: ["instagram", "th"], metaDownloadRetryCount: attempt },
        });
        expect(log.mock.invocationCallOrder.at(-1)).toBeGreaterThan(update.mock.invocationCallOrder.at(-1)!);
        expect(log).toHaveBeenLastCalledWith(
          expect.objectContaining({ accountHandle: "@studio", willRetry: true, providerCode: 2_207_003 }),
          "Platform retry scheduled",
        );
        previous = data.errorDetails;
      }
      expect(await deferPostRetry("p", [threads], {}, segments, false, previous, { report })).toBe(false);
      expect(update).toHaveBeenCalledTimes(3);
      expect(log).toHaveBeenLastCalledWith(expect.objectContaining({ willRetry: false }), "Platform post failed");
      expect(log).toHaveBeenCalledTimes(7);
    } finally {
      log.mockRestore();
    }
  });

  it("only queues the remaining account when Instagram succeeds", async () => {
    const single = { ...threads, details: { ...threads.details, stage: "create_parent" } };
    expect(
      await deferPostRetry("p", [{ ...instagram, success: true }, single], {}, {}, false, {
        metaDownloadRetryCount: 1,
      }),
    ).toBe(true);
    expect(update.mock.calls[0][0].data.errorDetails).toMatchObject({
      retryAccountIds: ["th"],
      metaDownloadRetryCount: 2,
    });
  });

  it.each([
    { ...instagram, error: "PUBLISH_OUTCOME_UNKNOWN" },
    {
      ...instagram,
      placementResults: [
        { placement: "post" as const, success: false, error: "PREPARATION_ERROR" },
        { placement: "story" as const, success: false, error: "PUBLISH_OUTCOME_UNKNOWN" },
      ],
    },
    { ...instagram, details: { ...instagram.details, phase: "publish" } },
    { ...instagram, details: { ...instagram.details, httpStatus: 403 } },
    { ...instagram, details: { ...instagram.details, error: { ...provider, code: 190 } } },
    { ...threads, details: { ...threads.details, stage: "publish" } },
    { ...threads, details: { ...threads.details, stage: "wait_child" } },
    { ...threads, details: { ...threads.details, error: { code: 1, message: "Timeout" } } },
    { ...threads, platform: "facebook" },
  ])("does not infer safety from a timeout or an unrelated response: %j", async (result) => {
    expect(await deferPostRetry("p", [result], {}, {})).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it("never announces a retry if persistence fails", async () => {
    const log = jest.spyOn(postingLogger, "error").mockImplementation(() => {});
    try {
      update.mockRejectedValueOnce(new Error("queue unavailable"));
      await expect(deferPostRetry("p", [instagram], {}, {}, false, undefined, { report })).rejects.toThrow(
        "queue unavailable",
      );
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
