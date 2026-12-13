/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { PreviewImport } from "@/components/preview-import";
import { trackOnce } from "@/lib/analytics/plausible";
import { PREVIEW_KEY, PREVIEW_TTL } from "@/lib/preview/handoff";
import { consumePreviewSetup, loadPreview, previewOwner, previewReturn } from "@/lib/preview/recovery";
import type { ConnectedAccount } from "@/types";

const id = "98765432-1111-4111-8111-111111111111";
const mockParams = new URLSearchParams({ preview: id });
const mockRouter = { replace: jest.fn(), push: jest.fn() };
const mockDraft = {
  isHydrated: true,
  workspaceId: null,
  hasDraftContent: false,
  applyPreview: jest.fn(),
  selectedAccountIds: [],
  setSelectedAccountIds: jest.fn(),
  setPostingMode: jest.fn(),
};
jest.mock("next/navigation", () => ({ useSearchParams: () => mockParams, useRouter: () => mockRouter }));
jest.mock("@/components/post-draft-context", () => ({ usePostDraft: () => mockDraft }));
jest.mock("@/lib/analytics/plausible", () => ({ trackOnce: jest.fn() }));
jest.mock("@/lib/config", () => ({
  getPlatformName: (p: string) => p,
  getAccountDisplayName: () => "@test",
  isSocialPlatformEnabled: () => true,
}));
const variant = { platform: "x", message: "A fictional draft 🌍", thread: ["Second post"] };
function save(platform = "x", multi = false, ttl = PREVIEW_TTL) {
  localStorage.setItem(
    PREVIEW_KEY + id,
    JSON.stringify({
      expiresAt: Date.now() + ttl,
      preview: {
        version: 1,
        hasMedia: true,
        source: "post-preview",
        draftOrigin: "user",
        variants: [{ ...variant, platform }, ...(multi ? [{ ...variant, platform: "bluesky" }] : [])],
      },
    }),
  );
}
function mount(accounts: ConnectedAccount[] = []) {
  return render(createElement(PreviewImport, { userId: "one", accounts }));
}
beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  mockDraft.applyPreview.mockReturnValue(true);
  mockDraft.hasDraftContent = false;
  mockDraft.isHydrated = true;
  save();
});
afterEach(cleanup);
it.each(["x", "telegram"])("uses a single action with a scoped same-tab return for %s", (platform) => {
  save(platform);
  mount();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByText("Second post")).toBeTruthy();
  const action = screen.getByRole("button", { name: "Use this draft and connect " + platform });
  fireEvent.click(action);
  fireEvent.click(action);
  expect(mockDraft.applyPreview).toHaveBeenCalledTimes(1);
  expect(mockDraft.applyPreview).toHaveBeenCalledWith(id, platform, variant.message, variant.thread);
  const url = new URL(mockRouter.push.mock.calls[0][0], "https://app.simplepost.social");
  expect(url.searchParams.get("platform")).toBe(platform);
  expect(previewReturn(url.searchParams.get("returnTo"), null)).toBe("/schedule?preview=" + id);
  expect(url.href).not.toContain("fictional");
  const path = "/schedule?preview=" + id;
  expect(consumePreviewSetup(path, platform, previewOwner("one", null))).toBe(true);
  expect(consumePreviewSetup(path, platform, previewOwner("one", null))).toBe(false);
  expect(trackOnce).toHaveBeenCalledWith(
    expect.any(String),
    "Preview Draft Imported",
    { platform, source: "post-preview", draft_origin: "user", arm: "off", placement: "unknown" },
    true,
  );
});
it("requires confirmation and resets it when changing versions", () => {
  mockDraft.hasDraftContent = true;
  save("x", true);
  mount();
  const action = screen.getByRole("button", { name: "Use this draft" }) as HTMLButtonElement;
  expect(action.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  expect(action.disabled).toBe(false);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
  expect(action.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(action);
  expect(mockDraft.applyPreview).toHaveBeenCalledWith(id, "bluesky", variant.message, variant.thread);
});
it("offers an explicit destination choice for a connected account", () => {
  mount([{ id: "account", platform: "x" } as ConnectedAccount]);
  fireEvent.click(screen.getByRole("button", { name: "Use this draft" }));
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(mockDraft.setSelectedAccountIds).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /@test/ }));
  expect(mockDraft.setSelectedAccountIds).toHaveBeenCalledWith(["account"]);
});
it("rechecks expiry at apply time", () => {
  mount();
  save("x", false, -1);
  fireEvent.click(screen.getByRole("button", { name: /Use this draft/ }));
  expect(screen.getByRole("alert").textContent).toMatch(/expired/);
  expect(mockDraft.applyPreview).not.toHaveBeenCalled();
});
it("retains a copy option on storage failure without tracking import", () => {
  mockDraft.applyPreview.mockReturnValue(false);
  mount();
  fireEvent.click(screen.getByRole("button", { name: /Use this draft/ }));
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toContain("Second post");
  expect(trackOnce).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
});
it("waits for hydration and scopes recovery to the same user and workspace", () => {
  mockDraft.isHydrated = false;
  mount();
  expect(screen.queryByText("Second post")).toBeNull();
  loadPreview(id, previewOwner("one", null));
  expect(() => loadPreview(id, previewOwner("two", null))).toThrow();
  expect(() => loadPreview(id, previewOwner("one", "team"))).toThrow();
});
it("rebuilds only valid internal preview returns", () => {
  const target = "/schedule?preview=" + id;
  expect(previewReturn(target + "&next=evil", null)).toBe(target);
  expect(previewReturn(target + "&workspace=team", null)).toBeNull();
  expect(previewReturn("https://example.org" + target, null)).toBeNull();
  expect(previewReturn("/schedule?preview=../invalid", null)).toBeNull();
});
it("explains a failed connection when setup returns cancelled", () => {
  mockParams.set("connection", "cancelled");
  mockParams.set("connectionError", "unrecognized provider text");
  try {
    mount();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).not.toContain("unrecognized provider text");
    expect(alert.textContent?.length).toBeGreaterThan(0);
  } finally {
    mockParams.delete("connection");
    mockParams.delete("connectionError");
  }
});
