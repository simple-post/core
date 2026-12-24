import { downloadToTempFile } from "@simple-post/sdk";

import { assets, checkVideos, video } from "@/lib/media-series/assets";
import { batchSchema } from "@/lib/media-series/plan";
import { cutFor } from "@/lib/media-series/video";
import { createPhotoVideo } from "@/lib/photo-video/service";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/config/runtime", () => ({ appSettings: { POST_MEDIA_SECRET: "test-only" } }));
jest.mock("@/lib/features", () => ({}));
jest.mock("@/lib/prisma", () => ({
  prisma: { $transaction: jest.fn(), photoVideoProject: { findMany: jest.fn(), findUnique: jest.fn() } },
}));
jest.mock("@/lib/utils/storage-lifecycle", () => ({ queueStorageDeletion: jest.fn() }));
jest.mock("@/lib/media-series/fit", () => ({
  fitSeriesPhoto: jest.fn(async () => ({
    bytes: Buffer.from("photo"),
    filename: "test.jpg",
    contentType: "image/jpeg",
  })),
}));
jest.mock("node:fs/promises", () => ({ ...jest.requireActual("node:fs/promises"), unlink: jest.fn(async () => {}) }));
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  downloadToTempFile: jest.fn(async () => "temporary.jpg"),
  generateFileKey: jest.fn(() => "key"),
  uploadFromBuffer: jest.fn(async () => "https://example.test/series.jpg"),
}));
jest.mock("@/lib/media-library/service", () => ({
  seriesRpc: async () => ({
    id: "photo",
    type: "image",
    filename: "file.jpg",
    size: 5,
    contentType: "image/jpeg",
    url: "https://example.test/file.jpg",
  }),
}));
jest.mock("@/lib/photo-video/access", () => ({ hasPhotoVideoAccess: async () => true }));
jest.mock("@/lib/photo-video/service", () => ({
  maxProjects: 5,
  createPhotoVideo: jest.fn(async () => ({ id: "project", revision: 0, status: "queued" })),
}));
const row = batchSchema.parse({
  format: "video",
  assetIds: ["a", "b"],
  motion: "still",
  caption: "",
  crop: "original",
  accountId: "account",
  privacy: "private",
  at: "2027-01-01T10:00:00.000Z",
});
test("the hosted renderer gets the saved editor cut and never reuses a different cut", async () => {
  const cut = cutFor(row);
  await video("user", { ...row, cut });
  await video("user", { ...row, cut: { ...cut, aspectRatio: "1:1" } });
  const calls = jest.mocked(createPhotoVideo).mock.calls;
  expect(calls[0][1]).toMatch(/^series:/);
  expect(calls[1][1]).not.toEqual(calls[0][1]);
  expect(calls[1][4]).toMatchObject({ aspectRatio: "1:1", shots: cut.shots });
});
test("check the whole video lineup before scheduling any posts", async () => {
  (prisma.photoVideoProject.findMany as jest.Mock).mockResolvedValue([{ requestKey: "other" }]);
  const videos = Array.from({ length: 5 }, (_, i) => ({ ...row, assetIds: ["a", "photo-" + i] }));
  await expect(checkVideos("user", videos)).rejects.toThrow("4 more");
  await expect(checkVideos("user", videos.slice(0, 4))).resolves.toBeUndefined();
});

test("the queue reuses authorized originals in selection order and reports each completed photo", async () => {
  const progress = jest.fn(async (_done: number) => {});
  const originals = ["b", "a"].map((id) => ({
    id,
    url: "https://example.test/" + id,
    description: "Caption " + id,
    name: id,
    status: "ready",
    mimeType: "image/jpeg",
    width: 20,
    height: 20,
    thumbnailUrl: null,
    analysis: null,
    pending: false,
    memberships: [],
  }));
  const files = await assets("user", { ...row, format: "photos" }, ["instagram"], null, { originals, progress });
  expect(files?.map((f) => f.altText)).toEqual(["Caption a", "Caption b"]);
  expect(
    jest
      .mocked(downloadToTempFile)
      .mock.calls.slice(-2)
      .map((c) => c[0]),
  ).toEqual(["https://example.test/a", "https://example.test/b"]);
  expect(progress.mock.calls).toEqual([[1], [2]]);
});
