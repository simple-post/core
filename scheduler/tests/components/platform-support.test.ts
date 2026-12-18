/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, render, screen } from "@testing-library/react";

import { PlatformFilter } from "@/components/platform-filter";
import { PlatformSupportCaption, PlatformSupportPanel } from "@/components/platform-support";

const support = { supported: ["x", "bluesky"], comingSoon: ["instagram", "threads", "tiktok"] };
afterEach(cleanup);

it("tells an account with nothing usable which platforms work and which are coming", () => {
  render(createElement(PlatformSupportPanel, { feature: "analytics", support }));
  expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Analytics works with these platforms");
  const available = screen.getByText("Available now").nextElementSibling!;
  expect(available.textContent).toContain("X (Twitter)");
  expect(available.textContent).toContain("Bluesky");
  const coming = screen.getByText("Coming soon").nextElementSibling!;
  expect(coming.textContent).toContain("Instagram");
  expect(coming.textContent).toContain("TikTok");
  expect(screen.getByRole("img", { name: "Threads is coming soon" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Manage accounts" }).getAttribute("href")).toBe("/accounts");
});

it("says the feature itself is coming soon when no platform is available", () => {
  render(createElement(PlatformSupportPanel, { feature: "inbox", support: { supported: [], comingSoon: ["x"] } }));
  expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Inbox is coming soon");
  expect(screen.queryByText("Available now")).toBeNull();
  expect(screen.queryByRole("link", { name: "Manage accounts" })).toBeNull();
});

it("adds grayed-out platforms to the filter without making them selectable", () => {
  const onChange = jest.fn();
  render(createElement(PlatformFilter, { platforms: ["x"], comingSoon: ["x", "tiktok"], selected: [], onChange }));
  expect(screen.getByRole("button", { name: "X (Twitter)" })).toBeTruthy();
  const soon = screen.getAllByRole("img", { name: /is coming soon/ });
  expect(soon.map((element) => element.getAttribute("aria-label"))).toEqual(["TikTok is coming soon"]);
  soon[0].click();
  expect(onChange).not.toHaveBeenCalled();
});

it("summarizes support in one line", () => {
  render(createElement(PlatformSupportCaption, { support }));
  expect(screen.getByText(/Works with X \(Twitter\) and Bluesky\./)).toBeTruthy();
  expect(screen.getByText(/Coming soon: Instagram, Threads, and TikTok\./)).toBeTruthy();
});
