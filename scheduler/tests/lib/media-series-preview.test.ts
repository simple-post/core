import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import pathUtils from "node:path";

import { NextRequest } from "next/server";

import { downloadToTempFile, uploadFromBuffer } from "@simple-post/sdk";
import sharp from "sharp";

import { POST } from "@/app/api/media/series/route";
import { mediaScope, seriesRpc } from "@/lib/media-library/service";
import { hasPhotoVideoAccess } from "@/lib/photo-video/access";

jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: async () => ({ user: { id: "me" } }) }));
jest.mock("@/lib/partner/local", () => ({ ownOrigin: () => "https://app.test" }));
jest.mock("@/lib/media-library/service", () => ({ mediaScope: jest.fn(), seriesRpc: jest.fn() }));
jest.mock("@/lib/photo-video/access", () => ({ hasPhotoVideoAccess: jest.fn() }));
jest.mock("@/lib/photo-video/service", () => ({}));
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  downloadToTempFile: jest.fn(),
  uploadFromBuffer: jest.fn(),
}));

function preview(assetId: string, workspaceId: string | null = null) {
  return POST(
    new NextRequest("https://app.test/api/media/series", {
      method: "POST",
      headers: { origin: "https://app.test" },
      body: JSON.stringify({ action: "previewPhoto", assetId, workspaceId, url: "https://ignored.invalid/photo" }),
    }),
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(hasPhotoVideoAccess).mockResolvedValue(true);
  jest.mocked(mediaScope).mockImplementation(async (_, id) => id as string | null);
  jest.mocked(seriesRpc).mockResolvedValue({
    id: "a",
    type: "image",
    filename: "trip.webp",
    size: 5000,
    contentType: "image/webp",
    url: "https://storage.test/photo",
  });
});
it.each([
  ["photo:a", null],
  ["a", "team"],
])("prepares %s as a private editor JPEG from a fresh scoped export", async (assetId, workspaceId) => {
  const folder = await mkdtemp(pathUtils.join(tmpdir(), "series-preview-"));
  try {
    const path = pathUtils.join(folder, "source.webp");
    await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "green" } })
      .webp()
      .toFile(path);
    jest.mocked(downloadToTempFile).mockResolvedValueOnce(path);
    const response = await preview(assetId!, workspaceId);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mediaScope).toHaveBeenCalledWith("me", workspaceId);
    expect(seriesRpc).toHaveBeenCalledWith("me", { action: "export", assetId }, workspaceId);
    expect(downloadToTempFile).toHaveBeenCalledWith("https://storage.test/photo", undefined, expect.any(Number));
    expect(uploadFromBuffer).not.toHaveBeenCalled();
    const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    expect(meta).toMatchObject({ format: "jpeg", width: 1600, height: 800 });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
it("checks video access before retrieving photo bytes", async () => {
  jest.mocked(hasPhotoVideoAccess).mockResolvedValue(false);
  const response = await preview("a");
  expect(response.status).toBe(403);
  expect(seriesRpc).not.toHaveBeenCalled();
});
