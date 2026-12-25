import {
  fitRemoteImagesForAccounts,
  hydrateRemoteMediaSizesForAccounts,
  ImageFitError,
  ImageFitSourceUnavailableError,
} from "@simple-post/sdk";

import { mcpToolLogLevel, toMcpErrorDiagnostic } from "@/lib/mcp/tool-errors";
import { prisma } from "@/lib/prisma";
import { validateAccountReadiness } from "@/lib/validation/account-readiness";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  hydrateRemoteMediaSizesForAccounts: jest.fn(),
  fitRemoteImagesForAccounts: jest.fn(),
}));

jest.mock("@/lib/prisma", () => ({
  prisma: {
    userFeature: { findUnique: jest.fn().mockResolvedValue({ userId: "user-1" }) },
    connectedAccount: {
      findMany: jest.fn(),
    },
    storageDeletion: { findFirst: jest.fn().mockResolvedValue(null) },
  },
}));

jest.mock("@/lib/config", () => ({
  getPlatformById: (platform: string) => ({ id: platform, name: "X (Twitter)" }),
  isSocialPlatformEnabled: () => true,
}));

jest.mock("@/lib/validation/account-readiness", () => ({
  validateAccountReadiness: jest.fn(),
}));

const prismaMock = prisma as unknown as {
  connectedAccount: {
    findMany: jest.Mock;
  };
};
const hydrateRemoteMediaSizesMock = hydrateRemoteMediaSizesForAccounts as jest.MockedFunction<
  typeof hydrateRemoteMediaSizesForAccounts
>;

const connectedAccount = {
  id: "account-1",
  userId: "user-1",
  platform: "x",
  platformAccountId: "x-1",
  accessToken: "encrypted-access-token",
  refreshToken: "encrypted-refresh-token",
  tokenMetadata: { previewOnly: true },
  credentialRefreshRetryAt: null,
  credentialRefreshBlockedAt: null,
  tokenType: "Bearer",
  expiresAt: null,
  scope: null,
  username: "preview",
  displayName: "Preview Account",
  email: null,
  profilePicture: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

beforeEach(() => {
  jest.clearAllMocks();
  hydrateRemoteMediaSizesMock.mockResolvedValue([]);
});

it("marks preview-only accounts as unpublishable and strips credentials from validation output", async () => {
  prismaMock.connectedAccount.findMany.mockResolvedValue([connectedAccount]);

  const result = await validatePostForAccounts({
    userId: "user-1",
    message: "Hello",
    media: [],
    accountIds: ["account-1"],
  });

  expect(result.summary.errors).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "preview_only_account", meta: { accountId: "account-1" } }),
    ]),
  );
  expect(result.accounts[0]).toMatchObject({
    id: "account-1",
    accessToken: "",
    refreshToken: null,
    previewOnly: true,
  });
});

it("rejects a workspace's six-link Threads caption in server preflight", async () => {
  const account = { ...connectedAccount, platform: "threads", tokenMetadata: null };
  prismaMock.connectedAccount.findMany.mockResolvedValue([account]);
  const result = await validatePostForAccounts({
    userId: account.userId,
    workspaceId: "workspace-1",
    message: "Other destinations",
    accountIds: [account.id],
    accountOverrides: {
      [account.id]: { message: [1, 2, 3, 4, 5, 6].map((id) => `https://example.com/${id}`).join(" ") },
    },
    media: [],
  });
  expect(result.summary).toMatchObject({
    isValid: false,
    errors: [{ code: "too_many_links", limit: 5, actual: 6, meta: { accountId: account.id } }],
  });
});

it("can skip provider readiness checks for debounced media preflight", async () => {
  prismaMock.connectedAccount.findMany.mockResolvedValue([
    { ...connectedAccount, tokenMetadata: { previewOnly: false } },
  ]);

  await validatePostForAccounts({
    checkAccountReadiness: false,
    userId: "user-1",
    message: "Hello",
    media: [],
    accountIds: ["account-1"],
  });
  expect(validateAccountReadiness).not.toHaveBeenCalled();

  await validatePostForAccounts({
    userId: "user-1",
    message: "Hello",
    media: [],
    accountIds: ["account-1"],
  });
  expect(validateAccountReadiness).toHaveBeenCalledTimes(1);
});

it("passes shared, override, thread, and account-option media to the SDK boundary", async () => {
  prismaMock.connectedAccount.findMany.mockResolvedValue([
    { ...connectedAccount, platform: "youtube", tokenMetadata: { previewOnly: false } },
  ]);
  const media = [
    {
      id: "media-1",
      url: "https://cdn.example.com/video.mp4",
      type: "video" as const,
      filename: "video.mp4",
      size: 0,
    },
  ];
  const accountOptions = { "account-1": { thumbnailUrl: "https://cdn.example.com/thumbnail.png" } };
  const accountOverrides = { "account-1": { message: "Override", media } };
  const thread = [{ message: "Reply" }];

  await validatePostForAccounts({
    userId: "user-1",
    message: "Hello",
    media,
    accountIds: ["account-1"],
    accountOptions,
    accountOverrides,
    thread,
  });

  expect(hydrateRemoteMediaSizesMock).toHaveBeenCalledWith({
    media,
    accounts: [expect.objectContaining({ id: "account-1", platform: "youtube", accessToken: "" })],
    accountOptions,
    accountOverrides,
    thread,
  });
});

it("validates and persists the measured size returned through the SDK boundary", async () => {
  prismaMock.connectedAccount.findMany.mockResolvedValue([
    { ...connectedAccount, platform: "x", tokenMetadata: { previewOnly: false } },
  ]);
  const media = [
    {
      id: "media-1",
      url: "https://cdn.example.com/generated-image.png",
      type: "image" as const,
      filename: "generated-image.png",
      size: 0,
    },
  ];
  hydrateRemoteMediaSizesMock.mockImplementation(async ({ media: inspectedMedia }) => {
    inspectedMedia[0].size = 5_506_166;
    return [];
  });

  const result = await validatePostForAccounts({
    userId: "user-1",
    message: "Hello",
    media,
    accountIds: ["account-1"],
  });

  expect(media[0].size).toBe(5_506_166);
  expect(result.summary.errors).toContainEqual(
    expect.objectContaining({ platform: "x", code: "image_too_large", actual: 5_506_166 }),
  );
});

it("merges SDK media inspection failures into account and summary validation", async () => {
  prismaMock.connectedAccount.findMany.mockResolvedValue([
    { ...connectedAccount, platform: "x", tokenMetadata: { previewOnly: false } },
  ]);
  hydrateRemoteMediaSizesMock.mockResolvedValue([
    {
      platform: "x",
      severity: "error",
      code: "media_size_unavailable",
      message: "Size unavailable",
      field: "text.media[0]",
      meta: { accountId: "account-1" },
    },
  ]);

  const result = await validatePostForAccounts({
    userId: "user-1",
    message: "Hello",
    media: [],
    accountIds: ["account-1"],
  });

  expect(result.summary.isValid).toBe(false);
  expect(result.results[0]).toMatchObject({ isValid: false });
  expect(result.results[0].errors).toContainEqual(expect.objectContaining({ code: "media_size_unavailable" }));
  expect(result.summary.errors).toContainEqual(expect.objectContaining({ code: "media_size_unavailable" }));
});

it("fits only on opt-in and validates the persisted derivative after checking account ownership", async () => {
  prismaMock.connectedAccount.findMany.mockResolvedValue([connectedAccount]);
  const original = {
    id: "one",
    type: "image" as const,
    url: "https://cdn.example.com/original.png",
    filename: "original.png",
    size: 0,
  };
  const media = [original];
  jest.mocked(fitRemoteImagesForAccounts).mockImplementationOnce(async (content) => {
    content.media.splice(0, 1, { ...original, url: "https://cdn.example.com/fitted.jpg", filename: "fitted.jpg" });
  });
  hydrateRemoteMediaSizesMock.mockImplementationOnce(async (params) => {
    params.media[0].size = 1200;
    return [];
  });
  await validatePostForAccounts({
    userId: "user-1",
    message: "Photo",
    media,
    accountIds: ["account-1"],
    imageFit: "blur",
  });
  expect(fitRemoteImagesForAccounts).toHaveBeenCalledWith(
    expect.objectContaining({ media }),
    expect.any(Array),
    "blur",
    "user-1",
    expect.any(Function),
  );
  expect(media[0]).toMatchObject({ url: "https://cdn.example.com/fitted.jpg", size: 1200 });
  expect(original.url).toContain("original.png");
  jest.mocked(fitRemoteImagesForAccounts).mockClear();
  await validatePostForAccounts({ userId: "user-1", message: "Photo", media, accountIds: ["account-1"] });
  expect(fitRemoteImagesForAccounts).not.toHaveBeenCalled();
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  await expect(
    validatePostForAccounts({
      userId: "user-1",
      message: "Photo",
      media,
      accountIds: ["someone-elses-account"],
      imageFit: "crop",
    }),
  ).rejects.toThrow("accounts were not found");
  expect(fitRemoteImagesForAccounts).not.toHaveBeenCalled();
});

it("denies fitting before inspecting or uploading media when no grant exists", async () => {
  jest.mocked(prisma.userFeature.findUnique).mockResolvedValueOnce(null);
  await expect(
    validatePostForAccounts({
      userId: "user-1",
      message: "Photo",
      media: [],
      accountIds: ["account-1"],
      imageFit: "crop",
    }),
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(fitRemoteImagesForAccounts).not.toHaveBeenCalled();
  expect(hydrateRemoteMediaSizesForAccounts).not.toHaveBeenCalled();
  expect(prisma.connectedAccount.findMany).not.toHaveBeenCalled();
});

it("surfaces unfittable images as an actionable 400 instead of an unexpected 500", async () => {
  prismaMock.connectedAccount.findMany.mockResolvedValue([connectedAccount]);
  jest
    .mocked(fitRemoteImagesForAccounts)
    .mockRejectedValueOnce(new ImageFitError("Image fitting accepts files up to 32 MB."));
  await expect(
    validatePostForAccounts({
      userId: "user-1",
      message: "Photo",
      media: [],
      accountIds: ["account-1"],
      imageFit: "crop",
    }),
  ).rejects.toMatchObject({ statusCode: 400, message: "Image fitting accepts files up to 32 MB." });
});

it("asks for a fresh upload before fitting a post with an expired attachment", async () => {
  const storageBase = jest.replaceProperty(process, "env", {
    ...process.env,
    S3_STORAGE_BASE_URL: "https://files.example.com",
  });
  const key = "uploads/user-1/old-thumbnail.jpg";
  prismaMock.connectedAccount.findMany.mockResolvedValue([connectedAccount]);
  jest.mocked(prisma.storageDeletion.findFirst).mockResolvedValueOnce({
    key,
    userId: "user-1",
    state: "deleted",
    dueAt: new Date(),
    updatedAt: new Date(),
  });
  try {
    await expect(
      validatePostForAccounts({
        userId: "user-1",
        message: "A photo post",
        media: [],
        accountIds: ["account-1"],
        accountOptions: { "account-1": { thumbnailUrl: `https://files.example.com/${key}` } },
        imageFit: "crop",
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: "MEDIA_SOURCE_EXPIRED", recovery: "replace_media" });
    expect(prisma.storageDeletion.findFirst).toHaveBeenCalledWith({
      where: { key: { in: [key] }, state: { in: ["deleting", "deleted"] } },
      select: { key: true },
    });
    expect(fitRemoteImagesForAccounts).not.toHaveBeenCalled();
    expect(hydrateRemoteMediaSizesForAccounts).not.toHaveBeenCalled();
  } finally {
    storageBase.restore();
  }
});

it("tells MCP to replace an image that disappeared during fitting and records a warning", async () => {
  prismaMock.connectedAccount.findMany.mockResolvedValue([connectedAccount]);
  jest.mocked(fitRemoteImagesForAccounts).mockRejectedValueOnce(new ImageFitSourceUnavailableError());
  const error = await validatePostForAccounts({
    userId: "user-1",
    message: "A photo post",
    media: [],
    accountIds: ["account-1"],
    imageFit: "blur",
  }).catch((error: unknown) => error);
  expect(toMcpErrorDiagnostic(error)).toMatchObject({
    code: "MEDIA_SOURCE_EXPIRED",
    stage: "source_download",
    recovery: "replace_media",
    maxAutomaticRetries: 0,
    message: expect.stringContaining("reattach the file"),
  });
  expect(mcpToolLogLevel(error)).toBe("warn");
  expect(hydrateRemoteMediaSizesForAccounts).not.toHaveBeenCalled();
});

it("rejects fitting against an account the user does not own with 400, not 500", async () => {
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  await expect(
    validatePostForAccounts({
      userId: "user-1",
      message: "Photo",
      media: [],
      accountIds: ["someone-elses-account"],
      imageFit: "crop",
    }),
  ).rejects.toMatchObject({ statusCode: 400 });
});
