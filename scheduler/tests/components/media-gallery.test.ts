import type { Album, Item } from "@/components/media-library/client";
import { gallerySections, selectRange, insertionAnchor } from "@/components/media-library/gallery";

const album: Album = {
  id: "album",
  name: "Trip",
  version: 1,
  unsorted: false,
  sections: ["city", "sea"].map((id) => ({ id, title: id, _count: { sectionAssets: 2 } })),
};
function item(id: string, sectionId: string, order: number): Item {
  return {
    id,
    name: id,
    width: 400,
    height: 300,
    mimeType: "image/jpeg",
    status: "ready",
    url: null,
    thumbnailUrl: null,
    analysis: null,
    pending: false,
    memberships: [{ albumId: album.id, sectionId, order }],
  };
}
const items = [item("c", "sea", 0), item("b", "city", 1), item("a", "city", 0), item("d", "sea", 1)];

it("selects across sections in visible order, independent of upload order", () => {
  const visible = gallerySections(items, album).flatMap((s) => s.files.map((i) => i.id));
  expect(visible).toEqual(["a", "b", "c", "d"]);
  expect(gallerySections(items)[0].files).toEqual(items);
  expect(selectRange(visible, ["b"], "b", "d", true)).toEqual(["b", "c", "d"]);
  expect(selectRange(visible, ["d", "c"], "c", "a", true)).toEqual(["d", "c", "a", "b"]);
  expect(selectRange(visible, ["b", "a"], "a", "b", false)).toEqual(["a"]);
});
it("never anchors a move to a dragged asset and appends after the last item", () => {
  expect(insertionAnchor(items, 0, ["c", "b"])).toBe("a");
  expect(insertionAnchor(items, 3, ["d"])).toBeUndefined();
  expect(insertionAnchor(items, 4, ["a"])).toBeUndefined();
});
