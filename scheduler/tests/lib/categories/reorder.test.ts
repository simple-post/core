import { movePositions, sortCategories } from "@/lib/categories/reorder";

const categories = [
  { id: "b", position: 1 },
  { id: "a", position: 0 },
  { id: "c", position: 2 },
];

describe("category reordering", () => {
  it("sorts by position and keeps input order for ties", () => {
    expect(sortCategories(categories).map((category) => category.id)).toEqual(["a", "b", "c"]);
    expect(
      sortCategories([
        { id: "x", position: 0 },
        { id: "y", position: 0 },
      ]).map((category) => category.id),
    ).toEqual(["x", "y"]);
  });

  it("swaps with the neighbour and only reports changed positions", () => {
    expect(movePositions(categories, "b", "up")).toEqual([
      { id: "b", position: 0 },
      { id: "a", position: 1 },
    ]);
    expect(movePositions(categories, "b", "down")).toEqual([
      { id: "c", position: 1 },
      { id: "b", position: 2 },
    ]);
  });

  it("renumbers duplicate or gapped positions", () => {
    expect(
      movePositions(
        [
          { id: "a", position: 0 },
          { id: "b", position: 0 },
          { id: "c", position: 7 },
        ],
        "c",
        "up",
      ),
    ).toEqual([
      { id: "c", position: 1 },
      { id: "b", position: 2 },
    ]);
  });

  it("does nothing at the ends or for an unknown category", () => {
    expect(movePositions(categories, "a", "up")).toEqual([]);
    expect(movePositions(categories, "c", "down")).toEqual([]);
    expect(movePositions(categories, "zzz", "down")).toEqual([]);
  });
});
