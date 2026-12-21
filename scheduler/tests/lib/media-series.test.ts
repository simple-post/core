import { batchSchema, chooseBatches, configSchema, nextSlot, batchPhotos } from "@/lib/media-series/plan";
import { cutFor, saveCut, seriesCut } from "@/lib/media-series/video";
const source = { albumId: "one", size: 2, order: "ordered" as const };
const list = {
  sections: [
    {
      id: "first",
      photos: [
        { id: "a", key: "111" },
        { id: "b", key: "222" },
      ],
    },
    {
      id: "second",
      photos: [
        { id: "copy", key: "111" },
        { id: "c", key: "333" },
        { id: "d", key: "444" },
      ],
    },
  ],
};
test("personal approvals and direct team scheduling are rejected", () => {
  for (const [workspaceId, action, valid] of [
    [null, "review", false],
    ["team", "schedule", false],
    ["team", "review", true],
    [null, "schedule", true],
    [null, "draft", true],
    ["team", "draft", true],
  ]) {
    expect(configSchema.safeParse({ workspaceId, action, repeat: null }).success).toBe(valid);
  }
});
test("automatic picks use full unique batches, selection keeps the remainder", () => {
  expect(chooseBatches(list, source, new Set(), 3)).toEqual([
    ["a", "b"],
    ["c", "d"],
  ]);
  expect(chooseBatches(list, source, new Set(["111"]), 3)).toEqual([["b", "c"]]);
  expect(chooseBatches(list, { ...source, order: "section" }, new Set(["b"]), 2)).toEqual([["a"], ["c", "d"]]);
  expect(chooseBatches(list, { ...source, order: "shuffle" }, new Set(), 1, () => 0)).toEqual([["b", "c"]]);
  expect(batchPhotos(["a", "b", "c"], 2)).toEqual([["a", "b"], ["c"]]);
});
test("calendar recurrence preserves local time across DST and refuses nonexistent slots", () => {
  expect(nextSlot("2027-03-27T09:00:00.000Z", 1, "Europe/Berlin")).toBe("2027-03-28T08:00:00.000Z");
  expect(() => nextSlot("2027-03-27T01:30:00.000Z", 1, "Europe/Berlin")).toThrow();
});

test("an explicit preview retains the final partial date while automatic repeats wait for a full batch", () => {
  expect(chooseBatches(list, source, new Set(["111"]), 3, Math.random, true)).toEqual([["b", "c"], ["d"]]);
});

test("Simple Video applies style and timing to each day's own photos and allows one-day overrides", () => {
  const base = batchSchema.parse({
    format: "video",
    assetIds: ["a", "b"],
    motion: "still",
    caption: "",
    crop: "original",
    accountId: "account",
    privacy: "private",
    at: "2027-01-01T10:00:00.000Z",
  });
  const photos = { ...base, format: "photos" as const };
  const cut = cutFor(base);
  cut.aspectRatio = "16:9";
  cut.shots.reverse();
  cut.shots[0].frames = 90;
  cut.shots[0].caption = "Sunset";
  const all = saveCut([base, { ...base, assetIds: ["c", "d", "e"], caption: "Day two" }, photos], 0, cut, true);
  expect(all[0].assetIds).toEqual(["b", "a"]);
  expect(all[1].assetIds).toEqual(["c", "d", "e"]);
  expect(all[1].caption).toBe("Day two");
  expect(all[1].cut?.shots.map((s) => s.assetId)).toEqual(["photo-1", "photo-2", "photo-3"]);
  expect(all[1].cut?.shots[0]).toMatchObject({ caption: "Sunset", frames: 90 });
  expect(all[2]).toBe(photos);
  const changed = saveCut(all, 1, { ...cutFor(all[1]), aspectRatio: "1:1" }, false);
  expect(changed[1].cut?.aspectRatio).toBe("1:1");
  expect(changed[0].cut?.aspectRatio).toBe("16:9");
  expect(seriesCut.safeParse({ ...cut, shots: [{ ...cut.shots[0], assetId: "foreign" }] }).success).toBe(false);
  expect(
    seriesCut.safeParse({ ...changed[0].cut, music: { assetId: "external", gainDb: 0, startSeconds: 0 } }).success,
  ).toBe(false);
});
