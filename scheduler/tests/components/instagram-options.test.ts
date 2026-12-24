/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, render, screen } from "@testing-library/react";

import { InstagramOptions } from "@/features/platform-options/instagram-options";

const props = {
  accountId: "ig",
  media: [],
  onChange: jest.fn(),
  options: { locationId: "123", productTags: [{ productId: "456" }], brandedContentSponsorIds: ["789"] },
};

afterEach(cleanup);

it.each([false, true])("hides ID fields and the entire shopping section by default (Page login %s)", (viaFacebook) => {
  render(createElement(InstagramOptions, { ...props, viaFacebook }));
  expect(screen.getByLabelText("Collaborators")).toBeTruthy();
  expect(screen.getByText("Photo tags")).toBeTruthy();
  expect(screen.getByLabelText("Label this post as AI-generated")).toBeTruthy();
  expect(screen.queryByText("Location")).toBeNull();
  expect(screen.queryByText("Shopping, polls, and brand partners")).toBeNull();
  expect(screen.queryByLabelText(/Search places|Search products|Instagram username|Poll option/)).toBeNull();
  expect(screen.queryByDisplayValue(/123|456|789/)).toBeNull();
  expect(props.onChange).not.toHaveBeenCalled();
});

it("restores the advanced options and Page searches with explicit access", () => {
  render(createElement(InstagramOptions, { ...props, viaFacebook: true, advanced: true }));
  expect(screen.getByLabelText("Location")).toBeTruthy();
  expect(screen.getByLabelText("Product ID")).toBeTruthy();
  expect(screen.getByLabelText("Brand partner IDs 1")).toBeTruthy();
  expect(screen.getByLabelText("Poll option 1")).toBeTruthy();
  expect(screen.getByLabelText("Search places")).toBeTruthy();
  expect(screen.getByLabelText("Search products")).toBeTruthy();
  expect(screen.getByLabelText("Instagram username")).toBeTruthy();
});

it("hides the basic people fields only when the people tags editor replaces them", () => {
  render(createElement(InstagramOptions, { ...props, viaFacebook: false, peopleTags: true }));
  expect(screen.queryByLabelText("Collaborators")).toBeNull();
  expect(screen.queryByText("Photo tags")).toBeNull();
  expect(screen.getByLabelText("Label this post as AI-generated")).toBeTruthy();
});
