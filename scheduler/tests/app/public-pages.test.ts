/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, render, screen } from "@testing-library/react";

import { generateMetadata as deletionMetadata } from "@/app/deletion/page";
import ImportPreviewPage from "@/app/import/page";
import { generateMetadata as notFoundMetadata } from "@/app/not-found";
import { GuestPreview } from "@/app/shared-post/guest-preview";
import { PREVIEW_KEY } from "@/lib/preview/handoff";

const mockRouter = { replace: jest.fn() };
const originalFetch = global.fetch;
const token = "x".repeat(43);
const preview = {
  version: 1,
  hasMedia: false,
  variants: [{ platform: "x", message: "Local draft", thread: ["Reply"] }],
};
const id = "98765432-1111-4111-8111-111111111111";

jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
jest.mock("@/lib/analytics/plausible", () => ({ trackEvent: jest.fn() }));
jest.mock("@/features/platform-preview/platform-post-preview", () => ({ PlatformPostPreview: () => null }));
jest.mock("@/lib/i18n/request-copy", () => ({ getUiCopy: async () => ({ copy: (s: string) => s }) }));

beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  jest.restoreAllMocks();
  jest.clearAllMocks();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

it("identifies deletion and missing pages without exposing translation slots in tab titles", async () => {
  await expect(deletionMetadata()).resolves.toMatchObject({ title: "Data deletion - SimplePost" });
  await expect(notFoundMetadata()).resolves.toMatchObject({ title: "404 - Page not found - SimplePost" });
});

it("offers a route home without requesting a missing share token", () => {
  render(createElement(GuestPreview));
  expect(screen.getByRole("status").textContent).toBe("Post not found");
  expect(screen.getByRole("link", { name: "Go home" }).getAttribute("href")).toBe("/");
  expect(global.fetch).not.toHaveBeenCalled();
});

it.each([404, 500])("offers recovery appropriate to the shared post response %s", async (status) => {
  window.history.replaceState(null, "", "/shared-post#" + token);
  jest.mocked(global.fetch).mockResolvedValue({ ok: false, status } as Response);
  render(createElement(GuestPreview));
  if (status === 404) expect(await screen.findByRole("link", { name: "Go home" })).toBeTruthy();
  else expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
});

it.each(["", "#preview=broken"])("explains an absent or invalid preview without blaming storage (%s)", (hash) => {
  window.history.replaceState(null, "", "/import" + hash);
  render(createElement(ImportPreviewPage));
  expect(screen.getByRole("status").textContent).toContain("Preview not found");
  expect(screen.getByRole("link", { name: "Continue to the composer" }).getAttribute("href")).toBe("/schedule");
  expect(window.location.hash).toBe("");
  expect(mockRouter.replace).not.toHaveBeenCalled();
});

it("keeps a copyable draft when storage fails", () => {
  window.history.replaceState(null, "", "/import#preview=" + encodeURIComponent(JSON.stringify(preview)));
  jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Quota exceeded");
  });
  render(createElement(ImportPreviewPage));
  expect(screen.getByRole("status").textContent).toContain("could not save");
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Local draft\n\nReply");
  expect(mockRouter.replace).not.toHaveBeenCalled();
});

it("stores a valid preview locally and redirects with only an opaque key", () => {
  window.history.replaceState(null, "", "/import#preview=" + encodeURIComponent(JSON.stringify(preview)));
  jest.spyOn(crypto, "randomUUID").mockReturnValue(id);
  render(createElement(ImportPreviewPage));
  expect(window.location.hash).toBe("");
  expect(JSON.parse(localStorage.getItem(PREVIEW_KEY + id)!).preview).toEqual(preview);
  expect(mockRouter.replace).toHaveBeenCalledWith("/schedule?preview=" + id);
});
