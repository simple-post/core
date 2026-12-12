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

it("only formats a site's post body when the author opts in", () => {
  const onChange = jest.fn();
  const props = { id: "blog", title: "", tags: [], onChange };
  const { rerender } = render(createElement(WordPressFields, props));
  const toggle = screen.getByRole("checkbox", { name: "Format as Markdown" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  expect(onChange).toHaveBeenLastCalledWith("bodyFormat", "markdown");
  rerender(createElement(WordPressFields, { ...props, bodyFormat: "markdown" }));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(onChange).toHaveBeenLastCalledWith("bodyFormat", undefined);
});
