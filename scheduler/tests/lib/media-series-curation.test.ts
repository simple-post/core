import { seriesRpc, library } from "@/lib/media-library/service";
import { albumCommand, albumRequests } from "@/lib/media-series/albums";
import { filterPhotos } from "@/lib/media-series/sources";

jest.mock("@/lib/prisma", () => ({}));
jest.mock("@/lib/billing/subscriptions", () => ({}));
jest.mock("@/lib/features", () => ({}));
jest.mock("@/lib/photo-video/access", () => ({}));
jest.mock("@/lib/partner/protocol", () => ({ LinkError: class extends Error {} }));
jest.mock("@/lib/workspaces/access", () => ({}));
jest.mock("@/lib/workspaces/connections", () => ({}));
jest.mock("@/lib/media-library/usage", () => ({}));
jest.mock("@/lib/media-library/service", () => ({ library: jest.fn(), seriesRpc: jest.fn() }));

const section = { id: "post", photos: [{ id: "old", key: "old" }] };
const album = { series: true, version: 3, sections: [section] };
const input = {
  action: "replace",
  albumId: "draft",
  version: 3,
  sectionId: "post",
  assetIds: ["next", "old"],
} as const;
test("editing one post preserves order and forwards the workspace and version", async () => {
  (seriesRpc as jest.Mock).mockResolvedValue(album);
  await albumCommand("u", "team", { ...input, assetIds: [...input.assetIds] });
  expect(seriesRpc).toHaveBeenLastCalledWith("u", { ...input, action: "replaceSeriesPhotos" }, "team");
  expect(albumRequests.some((schema) => schema.safeParse({ ...input, assetIds: ["a", "a"] }).success)).toBe(false);
});
test("stale, moved and non-series targets cannot be replaced", async () => {
  for (const data of [
    { ...album, version: 4 },
    { ...album, sections: [] },
    { ...album, series: false },
  ]) {
    (seriesRpc as jest.Mock).mockReset().mockResolvedValue(data);
    await expect(albumCommand("u", null, { ...input, assetIds: ["next"] })).rejects.toThrow();
    expect(seriesRpc).toHaveBeenCalledTimes(1);
  }
});
test("a brief searches the connected album and cannot inject photos from another album", async () => {
  (library as jest.Mock).mockResolvedValue({ ids: ["photo:blue", "photo:foreign"] });
  const list = {
    sections: [
      {
        id: "s",
        photos: [
          { id: "photo:blue", key: "x" },
          { id: "photo:red", key: "y" },
        ],
      },
    ],
  };
  const result = await filterPhotos(
    "u",
    { albumId: "photo:trip", order: "ordered", size: 3, query: "blue trains" },
    list,
    null,
  );
  expect(library).toHaveBeenCalledWith(
    "u",
    { action: "discover", albumId: "photo:trip", mode: "search", query: "blue trains" },
    null,
  );
  expect(result.sections[0].photos.map((p) => p.id)).toEqual(["photo:blue"]);
});
