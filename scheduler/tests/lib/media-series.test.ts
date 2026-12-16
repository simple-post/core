import { chooseBatches, configSchema, nextSlot, batchPhotos } from "@/lib/media-series/plan";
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
