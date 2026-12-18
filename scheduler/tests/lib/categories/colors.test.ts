import { createElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";

import { CategoryDot } from "@/components/scheduling/category-dot";
import { CategoryColorDot } from "@/components/scheduling/post-category-badge";
import { CATEGORY_COLOR_HEX, categoryColorHex } from "@/lib/categories/colors";
import { CATEGORY_COLORS } from "@/lib/categories/constants";

describe("category colours", () => {
  it("has one colour for every palette entry and falls back to slate", () => {
    expect(Object.keys(CATEGORY_COLOR_HEX).sort()).toEqual([...CATEGORY_COLORS].sort());
    expect(categoryColorHex("nope")).toBe(CATEGORY_COLOR_HEX.slate);
    expect(categoryColorHex(null)).toBe(CATEGORY_COLOR_HEX.slate);
  });

  it("draws both dot variants from the same map", () => {
    for (const color of CATEGORY_COLORS) {
      const hex = CATEGORY_COLOR_HEX[color];
      expect(renderToStaticMarkup(createElement(CategoryDot, { color }))).toContain(`background-color:${hex}`);
      expect(renderToStaticMarkup(createElement(CategoryColorDot, { color }))).toContain(`background-color:${hex}`);
    }
  });
});
