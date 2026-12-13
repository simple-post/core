/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { VideoPlacement } from "@/features/platform-options/video-placement";
import type { AccountOptionsMap, MediaFile } from "@/types";

const instagram = {
  id: "ig",
  platform: "instagram",
  platformAccountId: "pig",
  username: "brand",
  displayName: "Brand",
  email: null,
  instagramViaFacebook: true,
};
const photo = (id: string): MediaFile => ({ id, url: `https://example.com/${id}.jpg`, type: "image" }) as MediaFile;
const video = { id: "v", url: "https://example.com/v.mp4", type: "video" } as MediaFile;

function renderPlacement(media: MediaFile[], options: AccountOptionsMap = {}, account = instagram) {
  const onChange = jest.fn();
  render(
    createElement(VideoPlacement, {
      accounts: [account] as never,
      media,
      overrides: {},
      options,
      onChange,
    }),
  );
  return { onChange, checkbox: () => screen.getByRole("checkbox", { name: /Paid Partnership/ }) };
}

afterEach(cleanup);

it.each([
  ["a photo", [photo("a")]],
  ["a carousel", [photo("a"), photo("b"), video]],
  ["a Reel", [video]],
])("offers the Paid Partnership label on %s", (_name, media) => {
  const { onChange, checkbox } = renderPlacement(media);
  expect(checkbox().hasAttribute("disabled")).toBe(false);
  fireEvent.click(checkbox());
  expect(onChange).toHaveBeenCalledWith({ ig: { paidPartnership: true } });
});

it("labels the Reel of a Reel and Story placement", () => {
  const { checkbox } = renderPlacement([video], { ig: { placement: "both" } });
  expect(checkbox().hasAttribute("disabled")).toBe(false);
  expect(screen.getByText("Instagram labels the Reel. The Story is published without the label.")).toBeTruthy();
});

it("explains that a Story-only placement cannot carry the label", () => {
  const { checkbox } = renderPlacement([video], { ig: { placement: "story" } });
  expect(checkbox().hasAttribute("disabled")).toBe(true);
});

it("hides the label for Instagram connected without a Facebook Page", () => {
  renderPlacement([photo("a")], {}, { ...instagram, instagramViaFacebook: false });
  expect(screen.queryByRole("checkbox", { name: /Paid Partnership/ })).toBeNull();
});
