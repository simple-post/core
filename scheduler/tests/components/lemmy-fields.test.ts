/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { LemmyOptions } from "@/features/platform-options/lemmy-options";

afterEach(cleanup);

it("supports titles, links, alt text and NSFW marking in the shared Lemmy composer", () => {
  const update = jest.fn();
  render(createElement(LemmyOptions, { id: "news", update }));
  for (const [label, key, value] of [
    ["Article title (optional)", "title", "An announcement"],
    ["Destination Link (optional)", "link", "https://example.net"],
    ["Alt Text (optional)", "altText", "A green square"],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(update).toHaveBeenLastCalledWith(key, value);
  }
  fireEvent.click(screen.getByRole("checkbox"));
  expect(update).toHaveBeenLastCalledWith("sensitive", true);
});
