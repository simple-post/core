/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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

it("maps the grid opt-out to a false feed flag and hides it on Stories", () => {
  const onChange = jest.fn();
  const view = (options: Record<string, unknown>) =>
    createElement(InstagramOptions, {
      ...props,
      options,
      viaFacebook: false,
      onChange,
      media: [{ id: "video", filename: "reel.mp4", size: 123, type: "video", url: "https://example.com/reel.mp4" }],
    });
  const name = "Keep this Reel off my profile grid";
  const screenView = render(view({}));
  fireEvent.click(screen.getByLabelText(name));
  expect(onChange).toHaveBeenLastCalledWith({ shareToFeed: false });
  screenView.rerender(view({ shareToFeed: false }));
  expect(screen.getByLabelText(name).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByLabelText(name));
  expect(onChange).toHaveBeenLastCalledWith({ shareToFeed: true });
  screenView.rerender(view({ placement: "story" }));
  expect(screen.queryByLabelText(name)).toBeNull();
});

it("keeps business inventory read-only and links to Commerce Manager for an empty Instagram catalog list", async () => {
  const original = global.fetch;
  const onChange = jest.fn();
  const fetcher = jest
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: [{ id: "401", label: "Prints · Poster · SP · out of stock" }] }),
    })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [] }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [], taggingUnavailable: true }) });
  global.fetch = fetcher;
  try {
    render(createElement(InstagramOptions, { ...props, onChange, viaFacebook: true, advanced: true }));
    fireEvent.click(screen.getByText("Check inventory"));
    expect(await screen.findByText(/Prints · Poster/)).toBeTruthy();
    expect(screen.getByLabelText("Product ID").getAttribute("value")).toBe("456");
    fireEvent.click(screen.getByText("Show catalogs"));
    const commerce = await screen.findByText("Commerce Manager");
    expect(commerce.getAttribute("href")).toBe("https://business.facebook.com/commerce/");
    expect(screen.queryByText(/Prints · Poster/)).toBeNull();
    expect(screen.getByText(/No catalogs available/)).toBeTruthy();
    fireEvent.click(screen.getByText("Show catalogs"));
    expect(await screen.findByText(/not eligible for product tagging/)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    global.fetch = original;
  }
});
