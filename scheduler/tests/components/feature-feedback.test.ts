/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, useState } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { UiCopy } from "@/components/ui-copy";
import { ComposerLinkUtm } from "@/components/visual/composer-link-utm";
import { PositionInput } from "@/features/platform-options/instagram-tag-fields";
import { EMPTY_LINK_UTM_DRAFT } from "@/lib/link-utm/schema";
import { publishedDestinations } from "@/lib/posting/published-destinations";
import type { SocialPost } from "@/types";

afterEach(cleanup);
it("renders numeric rich text with the upload limit and preserves the help link", () => {
  const view = render(
    createElement(UiCopy, {
      source: "Up to {{size, number}} MiB per file. Platform limits also apply. <part1>Upload limits</part1>",
      values: { size: 50 },
      components: { part1: createElement("a", { href: "/limits" }) },
    }),
  );
  expect(view.container.textContent).toContain("Up to 50 MiB");
  expect(screen.getByRole("link").textContent).toBe("Upload limits");
});
it("accepts intermediate and localized decimals but rejects out-of-range tag positions", () => {
  function Field() {
    const [value, setValue] = useState<number>();
    return createElement(PositionInput, { label: "Position", value, change: setValue });
  }
  render(createElement(Field));
  const input = screen.getByLabelText<HTMLInputElement>("Position");
  for (const value of ["0", "0.", "0.25", "2", "-1", "1.1"]) fireEvent.change(input, { target: { value } });
  expect(input.value).toBe("0.25");
  fireEvent.change(input, { target: { value: "0,75" } });
  fireEvent.blur(input);
  expect(input.value).toBe("0.75");
});
it("keeps optional UTM fields collapsed unless they have saved values", () => {
  const view = render(createElement(ComposerLinkUtm, { value: EMPTY_LINK_UTM_DRAFT, onChange: jest.fn() }));
  expect(screen.getByLabelText("Medium").closest("details")?.open).toBe(false);
  expect(screen.getByLabelText("Campaign")).toBeTruthy();
  view.rerender(
    createElement(ComposerLinkUtm, { value: { ...EMPTY_LINK_UTM_DRAFT, medium: "social" }, onChange: jest.fn() }),
  );
  expect(screen.getByDisplayValue("social").closest("details")?.open).toBe(true);
});
it("recovers successful platforms for old posts without guessing between profiles", () => {
  const post = {
    status: "published",
    accountIds: [],
    accountResults: {
      old: { accountId: "old", success: true, platform: "twitter" },
      b: { accountId: "b", success: true, platform: "linkedin" },
    },
    accountOverrides: { old: { message: "Custom" } },
  } as unknown as SocialPost;
  const accounts = [
    { id: "new", platform: "x" },
    { id: "b", platform: "linkedin" },
  ];
  expect(publishedDestinations(post, accounts)).toMatchObject({
    accountIds: ["new", "b"],
    accountOverrides: { new: { message: "Custom" } },
  });
  expect(publishedDestinations(post, [...accounts, { id: "other", platform: "x" }]).accountIds).toEqual(["b"]);
});
