import type { Album } from "@/components/media-library/client";
import { visibleAlbums } from "@/components/media-library/visible-albums";
import { photoCommand, photoResult } from "@/lib/media-library/connected";
import type { PlanSummary } from "@/lib/media-series/plan";

jest.mock("@/lib/partner/protocol", () => ({ LinkError: class extends Error {} }));

test("namespaces live references, leaving captions, filenames, URLs and keys unchanged", () => {
  const value = {
    action: "file",
    from: "a",
    albumId: "b",
    sectionId: "s",
    requestKey: "key",
    title: "photo:title",
    assetIds: ["i"],
    groups: [["j"]],
    url: "https://example.test/a",
    messageId: "message",
  };
  const result = photoResult(value) as Record<string, unknown>;
  expect(result).toMatchObject({
    from: "photo:a",
    albumId: "photo:b",
    groups: [["photo:j"]],
    title: value.title,
    requestKey: "key",
    url: value.url,
  });
  expect(photoCommand(result)).toEqual({ action: "liveMedia", command: value });
  expect(photoCommand(value)).toBeNull();
  expect(() => photoCommand(result, "team")).toThrow();
  expect(() => photoCommand({ ...result, assetIds: ["not-live"] })).toThrow();
  expect(photoCommand({ action: "complete", uploadId: "photo:ticket" })).toMatchObject({
    command: { uploadId: "ticket" },
  });
  expect(
    photoCommand({ action: "draftCaptions", groups: [{ assetIds: ["photo:original"], platform: "x" }] }),
  ).toMatchObject({ command: { groups: [{ assetIds: ["original"], platform: "x" }] } });
});
test("keeps all active, upcoming and unstarted albums in the rail, and hides inactive runs", () => {
  const runs = ["active", "active", "active", "active", "paused", "cancelled", "failed", "done", "done"].map(
    (status, i) => ({
      status,
      albumId: String(i),
      action: "schedule",
      lastSlot: i === 7 ? "2028-01-01" : "2020-01-01",
    }),
  ) as PlanSummary[];
  const albums = [
    ...runs.map((p) => ({ id: p.albumId, series: true })),
    { id: "draft", series: true },
    { id: "normal" },
  ] as Album[];
  expect(visibleAlbums(albums, runs, "", Date.parse("2027-01-01")).map((a) => a.id)).toEqual([
    "0",
    "1",
    "2",
    "3",
    "7",
    "draft",
    "normal",
  ]);
});
