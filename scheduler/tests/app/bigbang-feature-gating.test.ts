import { NextRequest } from "next/server";

import { Feature } from "@prisma/client";
import { S3MediaUploader, getPresignedUploadUrl } from "@simple-post/sdk";

import { POST as presignPost } from "@/app/api/v1/upload/presign/route";
import { POST as uploadPost } from "@/app/api/v1/upload/route";
import { hasFeature, requireBigBang } from "@/lib/features";
import { prisma } from "@/lib/prisma";
import { hasDocumentMedia } from "@/lib/validation/document-content";

import type { Readable } from "node:stream";

jest.mock("@simple-post/sdk", () => ({
  S3MediaUploader: jest.fn(),
  generateFileKey: (_userId: string, filename: string) => `user/${filename}`,
  getPresignedUploadUrl: jest.fn(async () => ({
    uploadUrl: "https://storage/upload",
    publicUrl: "https://files.simplepost.social/user/deck.pdf",
  })),
  deleteFromStorage: jest.fn(async () => {}),
}));
jest.mock("@/lib/middleware/origin", () => ({ hasAllowedOrigin: () => true }));
jest.mock("@/lib/middleware/auth", () => ({
  requireAuth: jest.fn(async () => ({ user: { id: "user-1", email: "user@example.com" } })),
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    userFeature: {
      findUnique: jest.fn(),
    },
    connectedAccount: {
      findMany: async () => [],
    },
  },
}));
jest.mock("@/lib/logger", () => ({
  apiLogger: { error: jest.fn(), warn: jest.fn() },
  serializeError: (error: Error) => ({ name: error.name, message: error.message }),
}));

const mockedFindUnique = prisma.userFeature.findUnique as jest.Mock;
const mockedPresign = getPresignedUploadUrl as jest.Mock;
const mockedUploader = S3MediaUploader as jest.Mock;

describe("BIGBANG feature gating for LinkedIn PDF carousels", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedFindUnique.mockResolvedValue(null);
  });

  it("keeps BIGBANG as a private pilot requiring an explicit user_feature grant", async () => {
    expect(await hasFeature("user-1", Feature.BIGBANG)).toBe(false);
    await expect(requireBigBang("user-1")).rejects.toMatchObject({ statusCode: 403 });

    mockedFindUnique.mockResolvedValueOnce({ userId: "user-1" });
    expect(await hasFeature("user-1", Feature.BIGBANG)).toBe(true);
  });

  it("detects document media in root media, thread segments, and account overrides", () => {
    expect(hasDocumentMedia({ media: [{ type: "image" }] })).toBe(false);
    expect(hasDocumentMedia({ media: [{ type: "document" }] })).toBe(true);
    expect(hasDocumentMedia({ thread: [{ media: [{ type: "document" }] }] })).toBe(true);
    expect(hasDocumentMedia({ accountOverrides: { "acc-1": { media: [{ type: "document" }] } } })).toBe(true);
  });

  it("blocks PDF presign requests for users without BIGBANG and allows them with BIGBANG", async () => {
    const makeRequest = (filename: string, contentType: string) =>
      new NextRequest("https://app.simplepost.social/api/v1/upload/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename, contentType, size: 1024 }),
      });

    // Images still work without BIGBANG.
    const imageResponse = await presignPost(makeRequest("photo.png", "image/png"));
    expect(imageResponse.status).toBe(200);

    // PDFs are rejected without BIGBANG.
    const deniedPdfResponse = await presignPost(makeRequest("deck.pdf", "application/pdf"));
    expect(deniedPdfResponse.status).toBe(403);
    expect(mockedPresign).toHaveBeenCalledTimes(1);

    // PDFs succeed once BIGBANG is granted.
    mockedFindUnique.mockResolvedValueOnce({ userId: "user-1" });
    const allowedPdfResponse = await presignPost(makeRequest("deck.pdf", "application/pdf"));
    expect(allowedPdfResponse.status).toBe(200);
    expect(mockedPresign).toHaveBeenCalledTimes(2);
  });

  it("blocks direct PDF uploads before writing to storage when BIGBANG is not assigned", async () => {
    const uploadStream = jest.fn((stream: Readable) => {
      stream.resume();
      return Promise.resolve("https://files.simplepost.social/user/deck.pdf");
    });
    mockedUploader.mockImplementation(() => ({ uploadStream }));

    const body = new FormData();
    body.set("file", new Blob(["%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"], { type: "application/pdf" }), "deck.pdf");

    const denied = await uploadPost(
      new NextRequest("https://app.simplepost.social/api/v1/upload", { method: "POST", body }),
    );
    expect(denied.status).toBe(403);
    expect(uploadStream).not.toHaveBeenCalled();

    mockedFindUnique.mockResolvedValueOnce({ userId: "user-1" });
    const allowedBody = new FormData();
    allowedBody.set(
      "file",
      new Blob(["%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"], { type: "application/pdf" }),
      "deck.pdf",
    );
    const allowed = await uploadPost(
      new NextRequest("https://app.simplepost.social/api/v1/upload", { method: "POST", body: allowedBody }),
    );
    expect(allowed.status).toBe(200);
    expect(uploadStream).toHaveBeenCalledTimes(1);
  });
});
