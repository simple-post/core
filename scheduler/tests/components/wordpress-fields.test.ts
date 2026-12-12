/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { WordPressFields } from "@/features/platform-options/wordpress-fields";

afterEach(cleanup);

it("supports titles and keeps the separator while entering WordPress.com tags", () => {
  const onChange = jest.fn();
  render(createElement(WordPressFields, { id: "blog", title: "", tags: [], onChange }));
  fireEvent.change(screen.getByLabelText("Article title (optional)"), { target: { value: "A post" } });
  expect(onChange).toHaveBeenLastCalledWith("title", "A post");
  const tags = screen.getByLabelText("Tags (optional)") as HTMLInputElement;
  fireEvent.change(tags, { target: { value: "Travel, " } });
  expect(tags.value).toBe("Travel, ");
  fireEvent.change(tags, { target: { value: "Travel, books" } });
  expect(onChange).toHaveBeenLastCalledWith("tags", ["Travel", "books"]);
  fireEvent.change(tags, { target: { value: "" } });
  expect(onChange).toHaveBeenLastCalledWith("tags", undefined);
});
