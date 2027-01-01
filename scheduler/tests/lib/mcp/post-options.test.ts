import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { z } from "zod";

import { getBillingStatus } from "@/lib/billing/subscriptions";
import { PostsModel } from "@/lib/db";
import { toMcpErrorDiagnostic } from "@/lib/mcp/tool-errors";
import {
  createPost,
  createPostOutputSchema,
  createPostSchema,
  previewPost,
  previewPostOutputSchema,
  previewPostSchema,
  updateScheduledPost,
  updateScheduledPostOutputSchema,
  updateScheduledPostSchema,
} from "@/lib/mcp/tools/posts";
import { validatePost, validatePostOutputSchema, validatePostSchema } from "@/lib/mcp/tools/validation";
import { ingestPostMedia } from "@/lib/media-ingestion";
import { getPostingSummary, postToAccounts } from "@/lib/posting";
import { prisma } from "@/lib/prisma";
import { deleteMediaFiles } from "@/lib/utils/media-cleanup";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import { dispatchPostWebhooks } from "@/lib/webhooks";

import type { JsonSchemaType } from "@modelcontextprotocol/client";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn().mockResolvedValue(true) }));
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/media-ingestion", () => ({
  ingestPostMedia: jest.fn(async (_userId, input) => input),
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: jest.fn(),
    connectedAccount: { findMany: jest.fn() },
    post: { update: jest.fn() },
  },
}));
jest.mock("@/lib/mcp/tools/accounts", () => ({
  ...jest.requireActual("@/lib/mcp/tools/accounts"),
  listAccounts: jest.fn().mockResolvedValue({ accounts: [] }),
}));
jest.mock("@/lib/billing/subscriptions", () => ({
  assertCanCreatePost: jest.fn(),
  getBillingStatus: jest.fn().mockResolvedValue({ accessType: "stripe", trial: null }),
  lockUserForQuota: jest.fn(),
  toBillingSocialAccounts: jest.fn(),
}));
jest.mock("@/lib/oauth/credential-health", () => ({
  getCredentialIssuesForPublishTime: jest.fn().mockResolvedValue([]),
}));
jest.mock("@/lib/quote/source", () => ({ validateQuoteSource: jest.fn(), assertNoUnresolvedQuotes: jest.fn() }));
jest.mock("@/lib/repost/settings", () => ({
  resolvePostRepostSettings: jest.fn().mockResolvedValue({ enabled: false, delayHours: 12 }),
  buildPublishedRepostState: jest.fn().mockReturnValue({ repostStatus: "not_applicable", repostDueAt: null }),
}));
jest.mock("@/lib/validation/sdk-validation", () => ({ validatePostForAccounts: jest.fn() }));
jest.mock("@/lib/webhooks", () => ({ dispatchPostWebhooks: jest.fn() }));
jest.mock("@/lib/utils/media-cleanup", () => ({ deleteMediaFiles: jest.fn() }));
jest.mock("@/lib/posting", () => ({
  postToAccounts: jest.fn().mockResolvedValue([{ accountId: "tiktok-1", platform: "tiktok", success: true }]),
  getPostingSummary: jest.fn().mockReturnValue({ overallSuccess: true, successCount: 1, failureCount: 0 }),
}));

const savePost = jest.fn();
const loadPost = jest.fn();
const updatePost = jest.fn();
const accountOptions = {
  "tiktok-1": { privacyLevel: "SELF_ONLY" as const, allowComment: false },
  "facebook-1": { published: false as const },
};

const metaRetry = {
  code: "meta_media_retry",
  state: "waiting",
  automaticRetry: true,
  canScheduleRetry: false,
  tool: "inspect_posts",
  instructions: expect.stringContaining("Do not resubmit"),
};

it.each([
  {
    platform: "threads",
    details: {
      stage: "create_child",
      childIndex: 2,
      httpStatus: 400,
      error: { code: 1, error_subcode: 2_207_003, is_transient: false },
    },
    counter: "metaDownloadRetryCount",
    recovery: metaRetry,
  },
  {
    platform: "instagram",
    details: {
      phase: "create_media",
      httpStatus: 400,
      error: { code: -2, error_subcode: 2_207_003, is_transient: false },
    },
    counter: "metaDownloadRetryCount",
    recovery: metaRetry,
  },
  {
    platform: "instagram",
    details: { phase: "processing", statusCode: "ERROR", containerId: "failed-container" },
    counter: "instagramProcessingRetryCount",
    recovery: metaRetry,
  },
  {
    platform: "tiktok",
    details: { code: "media_unavailable", name: "MediaInspectionError" },
    counter: "tiktokProcessingRetryCount",
    recovery: {
      code: "media_unavailable",
      message: "Your post is saved. Another attempt is scheduled automatically.",
      state: "waiting",
      automaticRetry: true,
    },
  },
])(
  "queues an immediate $platform media failure ($counter) and returns the original scheduled post",
  async ({ platform, details, counter, recovery }) => {
    jest.mocked(getPostingSummary).mockReturnValueOnce({ overallSuccess: false, successCount: 0, failureCount: 1 });
    const accountId = `${platform}-1`;
    const accounts = [{ id: accountId, platform }];
    jest.mocked(prisma.connectedAccount.findMany).mockResolvedValueOnce(accounts as never);
    jest.mocked(validatePostForAccounts).mockResolvedValueOnce({
      accounts,
      results: [],
      summary: { isValid: true, errors: [], warnings: [] },
    } as never);
    jest.mocked(postToAccounts).mockResolvedValueOnce([
      {
        accountId,
        platform,
        success: false,
        error: "PREPARATION_ERROR",
        details,
      },
    ]);
    jest.mocked(prisma.post.update).mockImplementationOnce(({ data }) => {
      loadPost.mockResolvedValue({
        id: "post-1",
        message: "Media post",
        accountIds: [accountId],
        ...data,
      });
      return Promise.resolve({}) as never;
    });
    const result = await createPost(
      "user-1",
      createPostSchema.parse({
        message: "Media post",
        accountIds: [accountId],
        postingMode: "now",
      }),
    );
    expect(result.post).toMatchObject({ id: "post-1", status: "scheduled" });
    expect(result.postingResults).toMatchObject([{ accountId, success: false, recovery }]);
    expect(result.summary.scheduledCount).toBe(1);
    expect(prisma.post.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "post-1" },
        data: expect.objectContaining({ errorDetails: expect.objectContaining({ [counter]: 1 }) }),
      }),
    );
    expect(savePost).toHaveBeenCalledTimes(1);
    expect(updatePost).not.toHaveBeenCalled();
    expect(dispatchPostWebhooks).not.toHaveBeenCalled();
  },
);

it.each(["now", "schedule", "draft"] as const)(
  "persists photo music defaults and caption options for %s",
  async (postingMode) => {
    const result = await createPost(
      "user-1",
      createPostSchema.parse({
        message: "هدوء التفاصيل ✨ #IBDesign",
        accountIds: ["tiktok-1", "facebook-1"],
        media: [{ type: "image", url: "https://example.com/photo.jpg" }],
        accountOptions: { "tiktok-1": { title: "Title", description: "Caption #tag", privacyLevel: "SELF_ONLY" } },
        postingMode,
        ...(postingMode === "schedule" ? { scheduledFor: "2099-01-01T10:00:00Z" } : {}),
      }),
    );
    expect(result.post.accountOptions).toEqual({
      "tiktok-1": { title: "Title", description: "Caption #tag", privacyLevel: "SELF_ONLY", autoAddMusic: true },
    });
    expect(savePost).toHaveBeenCalledWith(
      expect.objectContaining({ accountOptions: result.post.accountOptions }),
      "user-1",
      {},
    );
    if (postingMode === "now")
      expect((postToAccounts as jest.Mock).mock.calls[0][4]).toEqual(result.post.accountOptions);
  },
);

it("returns a warning while scheduling beyond active trial expiry", async () => {
  jest.mocked(getBillingStatus).mockResolvedValueOnce({
    accessType: "trial",
    trial: { status: "active", expiresAt: "2026-09-25T12:00:00.000Z" },
  } as never);
  jest.mocked(validatePostForAccounts).mockResolvedValueOnce({
    accounts: [{ id: "facebook-1", platform: "facebook" }],
    results: [],
    summary: { isValid: true, errors: [], warnings: [] },
  } as never);

  const result = await createPost(
    "user-1",
    createPostSchema.parse({
      message: "Future post",
      accountIds: ["facebook-1"],
      postingMode: "schedule",
      scheduledFor: "2099-01-01T10:00:00Z",
    }),
  );

  expect(result.post.status).toBe("scheduled");
  expect(result.warnings).toEqual([
    expect.objectContaining({
      code: "TRIAL_EXPIRES_BEFORE_PUBLISH",
      message: expect.stringContaining("will not publish"),
    }),
  ]);
});

beforeEach(() => {
  jest.clearAllMocks();
  (ingestPostMedia as jest.Mock).mockImplementation(async (_userId, input) => input);
  (PostsModel as jest.Mock).mockImplementation(() => ({
    createPost: savePost,
    updatePost,
    getPostById: loadPost,
  }));
  loadPost.mockReset();
  updatePost.mockReset();
  (prisma.connectedAccount.findMany as jest.Mock).mockImplementation(async ({ where }) =>
    [
      { id: "tiktok-1", platform: "tiktok" },
      { id: "facebook-1", platform: "facebook" },
    ].filter((account) => where.id.in.includes(account.id)),
  );
  savePost.mockImplementation(async (post) => ({ ...post, id: "post-1" }));
  (prisma.$transaction as jest.Mock).mockImplementation(async (callback) => callback({}));
  (validatePostForAccounts as jest.Mock).mockResolvedValue({
    accounts: [
      { id: "tiktok-1", platform: "tiktok" },
      { id: "facebook-1", platform: "facebook" },
    ],
    results: [],
    summary: { isValid: true, errors: [], warnings: [] },
  });
});

it("persists and dispatches the ingested media URLs in thread segments", async () => {
  const originalThread = [{ message: "Reply", media: [{ type: "image" as const, url: "https://example.com/a.jpg" }] }];
  const ingestedThread = [
    { message: "Reply", media: [{ type: "image" as const, url: "https://cdn.simplepost.social/user-1/a.jpg" }] },
  ];
  (ingestPostMedia as jest.Mock).mockResolvedValueOnce({
    media: [],
    thread: ingestedThread,
    accountOptions: { "tiktok-1": { privacyLevel: "PUBLIC_TO_EVERYONE" } },
  });
  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    results: [],
    summary: { isValid: true, errors: [], warnings: [] },
  });

  await createPost(
    "user-1",
    createPostSchema.parse({
      message: "Root",
      accountIds: ["tiktok-1"],
      thread: originalThread,
      postingMode: "now",
    }),
  );

  expect(validatePostForAccounts).toHaveBeenCalledWith(expect.objectContaining({ thread: ingestedThread }));
  expect(savePost).toHaveBeenCalledWith(expect.objectContaining({ thread: ingestedThread }), "user-1", {});
  expect((postToAccounts as jest.Mock).mock.calls[0][6]).toEqual(ingestedThread);
});

it.each(["now", "schedule", "draft"] as const)(
  "preserves account options when creating a %s post",
  async (postingMode) => {
    const result = await createPost(
      "user-1",
      createPostSchema.parse({
        message: "Video",
        accountIds: ["tiktok-1", "facebook-1"],
        accountOptions,
        postingMode,
        ...(postingMode === "schedule" ? { scheduledFor: "2099-01-01T10:00:00Z" } : {}),
      }),
    );
    expect(result.post.accountOptions).toEqual(accountOptions);
    expect(validatePostForAccounts).toHaveBeenCalledWith(expect.objectContaining({ accountOptions }));
    expect(savePost).toHaveBeenCalledWith(expect.objectContaining({ accountOptions }), "user-1", {});
    if (postingMode === "now") {
      expect((postToAccounts as jest.Mock).mock.calls[0][4]).toEqual(accountOptions);
    } else {
      expect(postToAccounts).not.toHaveBeenCalled();
    }
  },
);

it.each(["now", "schedule"] as const)(
  "does not save or dispatch a %s post when platform validation fails",
  async (postingMode) => {
    (validatePostForAccounts as jest.Mock).mockResolvedValue({
      accounts: [{ id: "tiktok-1", platform: "tiktok" }],
      summary: { isValid: false, errors: [{ message: "TikTok audience is unavailable" }] },
    });
    await expect(
      createPost(
        "user-1",
        createPostSchema.parse({
          message: "Video",
          accountIds: ["tiktok-1"],
          postingMode,
          ...(postingMode === "schedule" ? { scheduledFor: "2099-01-01T10:00:00Z" } : {}),
        }),
      ),
    ).rejects.toThrow("TikTok audience is unavailable");
    expect(savePost).not.toHaveBeenCalled();
    expect(postToAccounts).not.toHaveBeenCalled();
  },
);

it("accepts privacy overrides and leaves platform-specific defaulting to the MCP handler", () => {
  for (const schema of [createPostSchema, previewPostSchema, validatePostSchema, updateScheduledPostSchema]) {
    const input = { postId: "post-1", message: "Video", accountIds: ["tiktok-1"] };
    expect(schema.parse(input).accountOptions).toBeUndefined();
    for (const privacyLevel of ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"]) {
      const options = { "tiktok-1": { privacyLevel } };
      expect(schema.parse({ ...input, accountOptions: options }).accountOptions).toEqual(options);
    }
    expect(schema.safeParse({ ...input, accountOptions: { "tiktok-1": { privacyLevel: "invalid" } } }).success).toBe(
      false,
    );
  }
});

it.each(["now", "schedule", "draft"] as const)(
  "defaults omitted TikTok privacy to public for %s",
  async (postingMode) => {
    const result = await createPost(
      "user-1",
      createPostSchema.parse({
        message: "Video",
        accountIds: ["tiktok-1", "facebook-1"],
        postingMode,
        ...(postingMode === "schedule" ? { scheduledFor: "2099-01-01T10:00:00Z" } : {}),
      }),
    );
    const expected = { "tiktok-1": { privacyLevel: "PUBLIC_TO_EVERYONE" } };
    expect(result.post.accountOptions).toEqual(expected);
    expect(savePost).toHaveBeenCalledWith(expect.objectContaining({ accountOptions: expected }), "user-1", {});
    expect(validatePostForAccounts).toHaveBeenCalledWith(expect.objectContaining({ accountOptions: expected }));
    if (postingMode === "now") expect((postToAccounts as jest.Mock).mock.calls[0][4]).toEqual(expected);
    else expect(postToAccounts).not.toHaveBeenCalled();
  },
);

it("uses the same public default for validation and previews", async () => {
  (validatePostForAccounts as jest.Mock).mockResolvedValue({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [{ accountId: "tiktok-1", platform: "tiktok", isValid: true, errors: [], warnings: [] }],
    summary: { isValid: true, errors: [], warnings: [] },
  });
  const input = { message: "Video", accountIds: ["tiktok-1"] };
  await validatePost("user-1", validatePostSchema.parse(input));
  await previewPost("user-1", previewPostSchema.parse(input));
  for (const [params] of (validatePostForAccounts as jest.Mock).mock.calls) {
    expect(params.accountOptions).toEqual({ "tiktok-1": { privacyLevel: "PUBLIC_TO_EVERYONE" } });
  }
});

it("uses the same photo music default for validation and previews", async () => {
  (validatePostForAccounts as jest.Mock).mockResolvedValue({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [{ accountId: "tiktok-1", platform: "tiktok", isValid: true, errors: [], warnings: [] }],
    summary: { isValid: true, errors: [], warnings: [] },
  });
  const input = {
    message: "Caption #tag",
    accountIds: ["tiktok-1"],
    media: [{ type: "image", url: "https://example.com/photo.jpg" }],
  };
  await validatePost("user-1", validatePostSchema.parse(input));
  await previewPost("user-1", previewPostSchema.parse(input));
  for (const [params] of (validatePostForAccounts as jest.Mock).mock.calls) {
    expect(params.accountOptions).toEqual({ "tiktok-1": { privacyLevel: "PUBLIC_TO_EVERYONE", autoAddMusic: true } });
  }
});

it.each([undefined, { "tiktok-1": { privacyLevel: "SELF_ONLY" } }])(
  "preserves saved privacy or persists the default when scheduling a draft",
  async (savedOptions) => {
    const post = {
      id: "post-1",
      message: "Video",
      status: "draft",
      accountIds: ["tiktok-1"],
      accountOptions: savedOptions,
      media: [],
      createdAt: new Date(),
      updatedAt: new Date("2026-09-05T00:00:00Z"),
      scheduledFor: null,
    };
    loadPost.mockResolvedValue(post);
    updatePost.mockImplementation(async (_id, updates) => ({ ...post, ...updates }));
    (validatePostForAccounts as jest.Mock).mockResolvedValue({
      accounts: [{ id: "tiktok-1", platform: "tiktok" }],
      platforms: ["tiktok"],
      results: [{ accountId: "tiktok-1", platform: "tiktok", isValid: true, errors: [], warnings: [] }],
      summary: { isValid: true, errors: [], warnings: [] },
    });
    await updateScheduledPost(
      "user-1",
      updateScheduledPostSchema.parse({
        postId: "post-1",
        postingMode: "schedule",
        scheduledFor: "2099-01-01T10:00:00Z",
      }),
    );
    const expected = savedOptions ?? { "tiktok-1": { privacyLevel: "PUBLIC_TO_EVERYONE" } };
    expect(updatePost).toHaveBeenCalledWith(
      "post-1",
      expect.objectContaining({ accountOptions: expected }),
      {
        status: "draft",
        updatedAt: post.updatedAt,
      },
      {},
    );
    expect(validatePostForAccounts).toHaveBeenCalledWith(expect.objectContaining({ accountOptions: expected }));
  },
);

it.each(["public", "draft"])(
  "preserves TikTok carousel and %s options through MCP validation, saving and dispatch",
  async (publishMode) => {
    const options = {
      "tiktok-1": {
        publishMode,
        autoAddMusic: publishMode === "public",
        photoCoverIndex: 3,
        title: "Title",
        description: "Description",
        ...(publishMode === "public" ? { privacyLevel: "SELF_ONLY" } : {}),
      },
    };
    (validatePostForAccounts as jest.Mock).mockResolvedValue({
      accounts: [{ id: "tiktok-1", platform: "tiktok" }],
      results: [],
      summary: { isValid: true, errors: [], warnings: [] },
    });
    const media = Array.from({ length: 7 }, (_, i) => ({ type: "image", url: `https://media.example.com/${i}.jpg` }));
    const result = await createPost(
      "user-1",
      createPostSchema.parse({
        message: "Photos",
        media,
        accountIds: ["tiktok-1"],
        accountOptions: options,
        postingMode: "now",
      }),
    );
    expect(result.post.accountOptions).toEqual(options);
    expect(savePost).toHaveBeenCalledWith(
      expect.objectContaining({
        accountOptions: options,
        media: expect.arrayContaining(media.map((item) => expect.objectContaining(item))),
      }),
      "user-1",
      {},
    );
    expect((postToAccounts as jest.Mock).mock.calls[0][4]).toEqual(options);
    expect(validatePostForAccounts).toHaveBeenCalledWith(expect.objectContaining({ accountOptions: options }));
  },
);

it.each(["crop", "blur"])("persists fitted media when imageFit=%s is explicitly requested", async (imageFit) => {
  (validatePostForAccounts as jest.Mock).mockImplementationOnce(async (params) => {
    params.media[0].url = "https://cdn.example.com/fitted.jpg";
    params.media[0].filename = "fitted-image.jpg";
    return {
      accounts: [{ id: "tiktok-1", platform: "tiktok" }],
      results: [],
      summary: { isValid: true, errors: [], warnings: [] },
    };
  });
  await createPost(
    "user-1",
    createPostSchema.parse({
      message: "Photo",
      accountIds: ["tiktok-1"],
      media: [{ type: "image", url: "https://example.com/source.png" }],
      postingMode: "draft",
      imageFit,
    }),
  );
  expect(validatePostForAccounts).toHaveBeenCalledWith(
    expect.objectContaining({ checkAccountReadiness: false, imageFit }),
  );
  expect(savePost).toHaveBeenCalledWith(
    expect.objectContaining({ media: [expect.objectContaining({ url: "https://cdn.example.com/fitted.jpg" })] }),
    "user-1",
    {},
  );
});

describe.each([undefined, "crop", "blur"] as const)("MCP media responses with imageFit=%s", (imageFit) => {
  it.each(["validate", "preview", "create-now", "create-schedule", "create-draft", "update-schedule", "update-draft"])(
    "%s conforms to its published JSON schema without losing internal media metadata",
    async (operation) => {
      const media = [
        { type: "image" as const, url: "https://example.com/photo.png", filename: "photo.png", size: 2048 },
        {
          type: "video" as const,
          url: "https://example.com/video.mp4",
          filename: "video.mp4",
          size: 4096,
          durationSec: 12,
          thumbnailUrl: "https://example.com/thumbnail.jpg",
        },
      ];
      // Importing attaches metadata even when fitting is not requested.
      (ingestPostMedia as jest.Mock).mockImplementation(async (_userId, input) => ({
        ...input,
        media: input.media.map((item: (typeof media)[number]) => ({
          ...item,
          contentType: item.type === "image" ? "image/png" : "video/mp4",
        })),
      }));
      (validatePostForAccounts as jest.Mock).mockImplementation(async (params) => {
        if (params.imageFit) {
          Object.assign(params.media[0], {
            id: "fitted-image-id",
            url: "https://cdn.example.com/fitted.jpg",
            filename: "fitted-image.jpg",
            contentType: "image/jpeg",
            size: 1024,
          });
        }
        return {
          accounts: [{ id: "tiktok-1", platform: "tiktok" }],
          platforms: ["tiktok"],
          results: [{ accountId: "tiktok-1", platform: "tiktok", isValid: true, errors: [], warnings: [] }],
          summary: { isValid: true, errors: [], warnings: [] },
        };
      });
      const currentPost = {
        id: "post-1",
        message: "Media",
        status: "draft",
        accountIds: ["tiktok-1"],
        accountOptions: {},
        media: [],
        createdAt: new Date("2026-09-05T00:00:00Z"),
        updatedAt: new Date("2026-09-05T00:00:00Z"),
        scheduledFor: null,
      };
      updatePost.mockImplementation(async (_id, updates) => ({ ...currentPost, ...updates }));
      const input = { message: "Media", accountIds: ["tiktok-1"], media, imageFit };
      const { response, validation, schema } = await (async () => {
        if (operation === "validate") {
          const response = await validatePost("user-1", validatePostSchema.parse(input));
          return { response, validation: response, schema: validatePostOutputSchema };
        }
        if (operation === "preview") {
          const response = await previewPost("user-1", previewPostSchema.parse(input));
          return { response, validation: response.validation, schema: previewPostOutputSchema };
        }
        const postingMode = operation.endsWith("schedule") ? "schedule" : operation.endsWith("draft") ? "draft" : "now";
        const postInput = {
          ...input,
          postingMode,
          ...(postingMode === "schedule" ? { scheduledFor: "2099-01-01T10:00:00Z" } : {}),
        };
        if (operation.startsWith("update-")) {
          loadPost.mockResolvedValue(currentPost);
          const response = await updateScheduledPost(
            "user-1",
            updateScheduledPostSchema.parse({ ...postInput, postId: "post-1" }),
          );
          return { response, validation: response.validation, schema: updateScheduledPostOutputSchema };
        }
        const response = await createPost("user-1", createPostSchema.parse(postInput));
        return { response, validation: response.validation, schema: createPostOutputSchema };
      })();

      // Validate the JSON sent to clients, not a Zod-parsed copy that silently
      // strips additional properties and would hide this protocol regression.
      // Zod and the MCP SDK use different TypeScript definitions for JSON Schema.
      const check = new AjvJsonSchemaValidator().getValidator(z.toJSONSchema(schema) as unknown as JsonSchemaType);
      // eslint-disable-next-line unicorn/prefer-structured-clone -- Exercise JSON wire serialization, including omitted undefined fields.
      const checked = check(JSON.parse(JSON.stringify(response)));
      expect(checked.errorMessage).toBeUndefined();
      expect(checked.valid).toBe(true);
      expect(validation?.fittedMedia).toEqual([
        imageFit
          ? { type: "image", url: "https://cdn.example.com/fitted.jpg", filename: "fitted-image.jpg", size: 1024 }
          : media[0],
        media[1],
      ]);

      const internalMedia = (validatePostForAccounts as jest.Mock).mock.calls[0][0].media;
      expect(internalMedia[0]).toEqual(
        expect.objectContaining({
          id: imageFit ? "fitted-image-id" : expect.any(String),
          contentType: imageFit ? "image/jpeg" : "image/png",
          url: validation?.fittedMedia?.[0].url,
        }),
      );
      expect(internalMedia[1]).toEqual(expect.objectContaining({ id: expect.any(String), contentType: "video/mp4" }));
      if (operation.startsWith("create-")) {
        expect(savePost.mock.calls[0][0].media).toEqual(internalMedia);
        if (operation === "create-now") expect((postToAccounts as jest.Mock).mock.calls[0][2]).toEqual(internalMedia);
      } else if (operation.startsWith("update-")) {
        expect(updatePost.mock.calls[0][1].media).toEqual(internalMedia);
      } else {
        expect(savePost).not.toHaveBeenCalled();
        expect(postToAccounts).not.toHaveBeenCalled();
      }
    },
  );
});

it("offers fitting methods after an image validation error without saving or publishing", async () => {
  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [
      {
        accountId: "tiktok-1",
        platform: "tiktok",
        isValid: false,
        errors: [{ severity: "error", code: "image_format_unsupported", message: "Unsupported PNG image" }],
        warnings: [],
      },
    ],
    summary: { isValid: false, errors: [{ code: "image_format_unsupported", message: "Unsupported PNG image" }] },
  });
  await expect(
    createPost("user-1", createPostSchema.parse({ message: "Photo", accountIds: ["tiktok-1"], postingMode: "now" })),
  ).rejects.toThrow(/crop.*blur.*imageFit/);
  expect(savePost).not.toHaveBeenCalled();
  expect(postToAccounts).not.toHaveBeenCalled();
});

it("saves a draft with unfittable images and reports what blocks publishing", async () => {
  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [
      {
        accountId: "tiktok-1",
        platform: "tiktok",
        isValid: false,
        errors: [
          { severity: "error", platform: "tiktok", code: "image_format_unsupported", message: "PNG must be converted" },
        ],
        warnings: [],
      },
    ],
    summary: {
      isValid: false,
      errors: [{ platform: "tiktok", code: "image_format_unsupported", message: "PNG must be converted" }],
      warnings: [],
    },
  });

  const result = await createPost(
    "user-1",
    createPostSchema.parse({ message: "Photo", accountIds: ["tiktok-1"], postingMode: "draft" }),
  );

  expect(savePost).toHaveBeenCalled();
  expect(postToAccounts).not.toHaveBeenCalled();
  expect(result.validation?.isValid).toBe(false);
  expect(result.validation?.accounts[0].errors[0].message).toBe("PNG must be converted");
  expect(result.imageFitHelp).toMatch(/PNG must be converted.*crop.*blur.*imageFit/);
});

it("still permits incomplete drafts with non-fittable validation errors", async () => {
  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [
      {
        accountId: "tiktok-1",
        platform: "tiktok",
        isValid: false,
        errors: [{ severity: "error", platform: "tiktok", code: "text_too_long", message: "Caption is too long" }],
        warnings: [],
      },
    ],
    summary: {
      isValid: false,
      errors: [{ platform: "tiktok", code: "text_too_long", message: "Caption is too long" }],
      warnings: [],
    },
  });

  const result = await createPost(
    "user-1",
    createPostSchema.parse({ message: "Draft copy", accountIds: ["tiktok-1"], postingMode: "draft" }),
  );

  expect(savePost).toHaveBeenCalled();
  expect(postToAccounts).not.toHaveBeenCalled();
  // The blocker is reported rather than swallowed: nothing else tells the user.
  expect(result.validation?.isValid).toBe(false);
  expect(result.validation?.summary.errorCount).toBe(1);
  expect(result.imageFitHelp).toBeUndefined();
});

it("saves a draft update with unfittable images and reports what blocks publishing", async () => {
  const post = {
    id: "post-1",
    message: "Photo",
    status: "draft",
    accountIds: ["tiktok-1"],
    accountOptions: undefined,
    media: [{ type: "image", url: "https://example.com/source.png", filename: "source.png" }],
    createdAt: new Date(),
    updatedAt: new Date("2026-09-05T00:00:00Z"),
    scheduledFor: null,
  };
  loadPost.mockResolvedValue(post);
  updatePost.mockImplementation(async (_id, updates) => ({ ...post, ...updates }));
  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [
      {
        accountId: "tiktok-1",
        platform: "tiktok",
        isValid: false,
        errors: [
          {
            severity: "error",
            code: "image_format_unsupported",
            message: "PNG must be converted",
          },
        ],
        warnings: [],
      },
    ],
    summary: {
      isValid: false,
      errors: [{ platform: "tiktok", code: "image_format_unsupported", message: "PNG must be converted" }],
      warnings: [],
    },
  });

  const result = await updateScheduledPost(
    "user-1",
    updateScheduledPostSchema.parse({ postId: "post-1", message: "Updated photo" }),
  );

  expect(updatePost).toHaveBeenCalled();
  expect(result.validation!.isValid).toBe(false);
  expect(result.validation!.accounts[0].errors[0].message).toBe("PNG must be converted");
  expect(result.validation!.imageFitHelp).toMatch(/crop.*blur.*imageFit/);
});

it("validates persisted account overrides before scheduling a draft through MCP", async () => {
  const accountOverrides = {
    "tiktok-1": {
      message: "Account-specific caption",
      media: [{ type: "image" as const, url: "https://example.com/override.png", filename: "override.png" }],
    },
  };
  const post = {
    id: "post-1",
    message: "Shared caption",
    status: "draft",
    accountIds: ["tiktok-1"],
    accountOptions: undefined,
    accountOverrides,
    media: [],
    createdAt: new Date(),
    updatedAt: new Date("2026-09-05T00:00:00Z"),
    scheduledFor: null,
  };
  loadPost.mockResolvedValue(post);
  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [
      {
        accountId: "tiktok-1",
        platform: "tiktok",
        isValid: false,
        errors: [
          {
            severity: "error",
            code: "media_aspect_ratio_unsupported",
            message: "The override image aspect ratio is unsupported",
          },
        ],
        warnings: [],
      },
    ],
    summary: {
      isValid: false,
      errors: [
        {
          platform: "tiktok",
          severity: "error",
          code: "media_aspect_ratio_unsupported",
          message: "The override image aspect ratio is unsupported",
        },
      ],
      warnings: [],
    },
  });

  await expect(
    updateScheduledPost(
      "user-1",
      updateScheduledPostSchema.parse({
        postId: "post-1",
        postingMode: "schedule",
        scheduledFor: "2099-01-01T10:00:00Z",
      }),
    ),
  ).rejects.toThrow("override image aspect ratio is unsupported");
  expect(validatePostForAccounts).toHaveBeenCalledWith(expect.objectContaining({ accountOverrides }));
  expect(updatePost).not.toHaveBeenCalled();
});

it("keeps thread media, contentType and media ids when fitting an existing post", async () => {
  const post = {
    id: "post-1",
    message: "Photo",
    status: "scheduled",
    accountIds: ["tiktok-1"],
    accountOptions: undefined,
    media: [{ id: "root-media", type: "image", url: "https://example.com/root.png", filename: "root.png", size: 1 }],
    thread: [
      {
        message: "Second",
        media: [
          {
            id: "thread-media",
            type: "image",
            url: "https://example.com/segment.png",
            filename: "segment.png",
            size: 1,
          },
        ],
      },
    ],
    createdAt: new Date(),
    updatedAt: new Date("2026-09-05T00:00:00Z"),
    scheduledFor: new Date("2099-01-01T10:00:00Z"),
  };
  loadPost.mockResolvedValue(post);
  updatePost.mockImplementation(async (_id, updates) => ({ ...post, ...updates }));
  (validatePostForAccounts as jest.Mock).mockImplementationOnce(async (params) => {
    Object.assign(params.media[0], { url: "https://cdn.example.com/root-fitted.jpg", contentType: "image/jpeg" });
    Object.assign(params.thread[0].media[0], {
      url: "https://cdn.example.com/segment-fitted.jpg",
      contentType: "image/jpeg",
    });
    return {
      accounts: [{ id: "tiktok-1", platform: "tiktok" }],
      platforms: ["tiktok"],
      results: [{ accountId: "tiktok-1", platform: "tiktok", isValid: true, errors: [], warnings: [] }],
      summary: { isValid: true, errors: [], warnings: [] },
    };
  });

  await updateScheduledPost("user-1", updateScheduledPostSchema.parse({ postId: "post-1", imageFit: "crop" }));

  const [, updates] = updatePost.mock.calls[0];
  // The segment keeps its media instead of being flattened to text only.
  expect(updates.thread).toEqual([
    expect.objectContaining({
      message: "Second",
      media: [
        expect.objectContaining({ url: "https://cdn.example.com/segment-fitted.jpg", contentType: "image/jpeg" }),
      ],
    }),
  ]);
  // Fitted values survive without a lossy round-trip through the wire schema.
  expect(updates.media).toEqual([
    expect.objectContaining({
      id: "root-media",
      url: "https://cdn.example.com/root-fitted.jpg",
      contentType: "image/jpeg",
    }),
  ]);
});

it("queues the originals replaced by fitting for cleanup", async () => {
  const post = {
    id: "post-1",
    message: "Photo",
    status: "scheduled",
    accountIds: ["tiktok-1"],
    accountOptions: undefined,
    media: [{ id: "root-media", type: "image", url: "https://example.com/root.png", filename: "root.png", size: 1 }],
    createdAt: new Date(),
    updatedAt: new Date("2026-09-05T00:00:00Z"),
    scheduledFor: new Date("2099-01-01T10:00:00Z"),
  };
  loadPost.mockResolvedValue(post);
  updatePost.mockImplementation(async (_id, updates) => ({ ...post, ...updates }));
  (validatePostForAccounts as jest.Mock).mockImplementationOnce(async (params) => {
    params.media[0].url = "https://cdn.example.com/root-fitted.jpg";
    return {
      accounts: [{ id: "tiktok-1", platform: "tiktok" }],
      platforms: ["tiktok"],
      results: [{ accountId: "tiktok-1", platform: "tiktok", isValid: true, errors: [], warnings: [] }],
      summary: { isValid: true, errors: [], warnings: [] },
    };
  });

  await updateScheduledPost("user-1", updateScheduledPostSchema.parse({ postId: "post-1", imageFit: "crop" }));

  expect(deleteMediaFiles).toHaveBeenCalledWith("user-1", [
    expect.objectContaining({ url: "https://example.com/root.png" }),
  ]);
});

it("keeps segment media when a thread is replaced with text-only segments", async () => {
  const segmentMedia = [
    { id: "segment-image", type: "image" as const, url: "https://example.com/segment.jpg", filename: "s.jpg", size: 1 },
  ];
  const post = {
    id: "post-1",
    message: "Root",
    status: "draft",
    accountIds: ["tiktok-1"],
    accountOptions: undefined,
    media: [],
    thread: [{ message: "Second", media: segmentMedia }],
    createdAt: new Date(),
    updatedAt: new Date("2026-09-05T00:00:00Z"),
    scheduledFor: null,
  };
  loadPost.mockResolvedValue(post);
  updatePost.mockImplementation(async (_id: string, updates: Record<string, unknown>) => ({ ...post, ...updates }));

  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [{ accountId: "tiktok-1", platform: "tiktok", isValid: true, errors: [], warnings: [] }],
    summary: { isValid: true, errors: [], warnings: [] },
  });

  await updateScheduledPost(
    "user-1",
    updateScheduledPostSchema.parse({ postId: "post-1", thread: [{ message: "Edited second" }] }),
  );

  const [, updates] = updatePost.mock.calls[0];
  expect(updates.thread).toEqual([{ message: "Edited second", media: segmentMedia }]);
  // Nothing was orphaned, so nothing is deleted.
  expect(deleteMediaFiles).not.toHaveBeenCalled();
});

it("drops media for a segment the caller removed", async () => {
  const post = {
    id: "post-1",
    message: "Root",
    status: "draft",
    accountIds: ["tiktok-1"],
    accountOptions: undefined,
    media: [],
    thread: [
      {
        message: "Second",
        media: [{ id: "a", type: "image", url: "https://example.com/a.jpg", filename: "a", size: 1 }],
      },
      {
        message: "Third",
        media: [{ id: "b", type: "image", url: "https://example.com/b.jpg", filename: "b", size: 1 }],
      },
    ],
    createdAt: new Date(),
    updatedAt: new Date("2026-09-05T00:00:00Z"),
    scheduledFor: null,
  };
  loadPost.mockResolvedValue(post);
  updatePost.mockImplementation(async (_id: string, updates: Record<string, unknown>) => ({ ...post, ...updates }));

  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [{ accountId: "tiktok-1", platform: "tiktok", isValid: true, errors: [], warnings: [] }],
    summary: { isValid: true, errors: [], warnings: [] },
  });

  await updateScheduledPost(
    "user-1",
    updateScheduledPostSchema.parse({ postId: "post-1", thread: [{ message: "Second" }] }),
  );

  const [, updates] = updatePost.mock.calls[0];
  expect(updates.thread).toHaveLength(1);
  expect(deleteMediaFiles).toHaveBeenCalledWith("user-1", [expect.objectContaining({ id: "b" })]);
});

it("tells the client a fittable failure is retryable with imageFit", async () => {
  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [],
    summary: {
      isValid: false,
      errors: [{ platform: "tiktok", code: "image_format_unsupported", message: "PNG must be converted" }],
      warnings: [],
    },
  });

  const error = await createPost(
    "user-1",
    createPostSchema.parse({ message: "Photo", accountIds: ["tiktok-1"], postingMode: "now" }),
  ).catch((error_) => error_);

  // The prose says "retry with imageFit", so the machine-readable half must agree.
  expect(error).toMatchObject({ code: "POST_IMAGE_FIT_AVAILABLE", recovery: "retry_with_image_fit" });
  expect(error.maxAutomaticRetries).toBe(1);
  expect(savePost).not.toHaveBeenCalled();
});

it("offers a Threads-only edit without saving or retrying the scheduled update", async () => {
  jest
    .mocked(prisma.connectedAccount.findMany)
    .mockResolvedValueOnce([{ id: "threads-1", platform: "threads" }] as never);
  loadPost.mockResolvedValue({
    id: "post-1",
    message: "Original",
    status: "scheduled",
    accountIds: ["threads-1"],
    media: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    scheduledFor: new Date(Date.now() + 86_400_000),
  });
  const errors = [{ platform: "threads", severity: "error", code: "text_too_long", message: "Too long" }];
  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "threads-1", platform: "threads" }],
    platforms: ["threads"],
    results: [{ accountId: "threads-1", platform: "threads", isValid: false, errors, warnings: [] }],
    summary: { isValid: false, errors, warnings: [] },
  });
  const error = await updateScheduledPost(
    "user-1",
    updateScheduledPostSchema.parse({ postId: "post-1", message: "A".repeat(501) }),
  ).catch((error_) => error_);
  expect(error).toMatchObject({ code: "POST_VALIDATION_FAILED" });
  expect(toMcpErrorDiagnostic(error)).toMatchObject({
    suggestion: expect.stringContaining("shorter Threads version"),
    recovery: "stop",
    maxAutomaticRetries: 0,
  });
  expect(updatePost).not.toHaveBeenCalled();
});

it("leaves a non-fittable failure as a plain stop", async () => {
  (validatePostForAccounts as jest.Mock).mockResolvedValueOnce({
    accounts: [{ id: "tiktok-1", platform: "tiktok" }],
    platforms: ["tiktok"],
    results: [],
    summary: {
      isValid: false,
      errors: [{ platform: "tiktok", code: "text_too_long", message: "Caption is too long" }],
      warnings: [],
    },
  });

  const error = await createPost(
    "user-1",
    createPostSchema.parse({ message: "Photo", accountIds: ["tiktok-1"], postingMode: "now" }),
  ).catch((error_) => error_);

  expect(error).toMatchObject({
    code: "POST_VALIDATION_FAILED",
    statusCode: 400,
    recovery: "stop",
    maxAutomaticRetries: 0,
    logContext: { accountIds: ["tiktok-1"], platforms: ["tiktok"] },
  });
  expect(error.message).toContain("Caption is too long");
});

it("returns and stores the observed Threads parent independently of the requested ID", async () => {
  const accountId = "threads-1";
  const accounts = [{ id: accountId, platform: "threads" }];
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValueOnce(accounts as never);
  jest.mocked(validatePostForAccounts).mockResolvedValueOnce({
    accounts,
    results: [],
    summary: { isValid: true, errors: [], warnings: [] },
  } as never);
  const published = {
    accountId,
    platform: "threads",
    success: true,
    postId: "333",
    postUrl: "https://www.threads.com/@user/post/abcd",
    parentPostId: "222",
    replyVerification: "mismatch" as const,
  };
  jest.mocked(postToAccounts).mockResolvedValueOnce([published]);
  const result = await createPost(
    "user-1",
    createPostSchema.parse({
      message: "Reply",
      accountIds: [accountId],
      accountOptions: { [accountId]: { replyToId: "111" } },
      postingMode: "now",
    }),
  );
  expect(result.postingResults).toMatchObject([published]);
  expect(updatePost).toHaveBeenCalledWith(
    "post-1",
    expect.objectContaining({
      status: "published",
      accountResults: { [accountId]: expect.objectContaining(published) },
    }),
  );
});
