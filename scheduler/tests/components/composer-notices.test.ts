/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ComposerSubmitNotice } from "@/components/visual/composer-submit-notice";
import { YouTubeVisibility } from "@/features/platform-options/youtube-visibility";

const account = {
  id: "bsky",
  platform: "bluesky",
  username: "someone.example",
  displayName: "Someone",
  email: null,
  platformAccountId: "did",
};
const broken = { ...account, credentialStatus: { severity: "error" as const } };
const props = { reconnectHref: (id: string) => `/reconnect/${id}`, onRemove: jest.fn() };
const notice = (extra: Partial<Parameters<typeof ComposerSubmitNotice>[0]>) =>
  render(createElement(ComposerSubmitNotice, { ...props, accounts: [account], ...extra }));

afterEach(cleanup);

it("names a disconnected account next to the button before anything is submitted", () => {
  const onReconnect = jest.fn(() => false);
  const onRemove = jest.fn();
  notice({ accounts: [broken], onReconnect, onRemove });

  expect(screen.getByRole("alert").textContent).toContain("Bluesky · someone.example needs to be reconnected.");
  const link = screen.getByRole("link", { name: "Reconnect" });
  expect(link.getAttribute("href")).toBe("/reconnect/bsky");
  // False keeps the page open, because the edits could not be stored.
  expect(fireEvent.click(link)).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Remove from this post" }));
  expect(onRemove).toHaveBeenCalledWith("bsky");
});

it("stays quiet for drafts, healthy accounts and errors nobody asked about yet", () => {
  notice({ accounts: [broken], draft: true });
  notice({ failure: "The caption is too long." });
  expect(screen.queryByRole("alert")).toBeNull();
  notice({ failure: "The caption is too long.", showErrors: true });
  expect(screen.getByRole("alert").textContent).toContain("The caption is too long.");
});

it("shows the visibility a YouTube video will get, starting with Private", () => {
  const channel = { ...account, id: "yt", platform: "youtube" };
  const view = (options: Parameters<typeof YouTubeVisibility>[0]["options"], accounts = [channel]) =>
    createElement(YouTubeVisibility, { accounts, options, onChange: jest.fn() });

  const { rerender, container } = render(view({}));
  expect(container.textContent).toContain("Only you can watch this video.");
  rerender(view({ yt: { privacyStatus: "public" } }));
  expect(container.textContent).toContain("Anyone can find and watch this video.");
  rerender(view({ yt: { privacyStatus: "public", publishAt: "2030-01-01T09:00:00Z" } }));
  expect(container.textContent).toContain("Private until the publication time");
  expect(screen.getByRole("combobox").hasAttribute("disabled")).toBe(true);
  rerender(view({}, [account]));
  expect(container.textContent).toBe("");
});
