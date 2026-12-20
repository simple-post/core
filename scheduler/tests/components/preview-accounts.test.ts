/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import AccountsPage from "@/app/(protected)/accounts/page";
import { PREVIEW_KEY } from "@/lib/preview/handoff";
import { previewOwner, requestPreviewSetup } from "@/lib/preview/recovery";

const mockRouter = { replace: jest.fn() };
let mockParams = new URLSearchParams();
const mockConnect = jest.fn();
const mockClient = { invalidateQueries: jest.fn() };
jest.mock("next/navigation", () => ({ useSearchParams: () => mockParams, useRouter: () => mockRouter }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => mockClient }));
jest.mock("@/lib/query-client", () => ({ queryKeys: {} }));
jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ data: { user: { id: "owner" } } }) }));
jest.mock("@/lib/config", () => {
  const platforms = jest.requireActual("@/components/visual/platforms");
  return { ...platforms, SOCIAL_PLATFORMS: platforms.ALL_SOCIAL_PLATFORMS };
});
jest.mock("@/components/workspaces/switcher", () => ({
  useWorkspaceIndex: () => ({ id: null }),
  workspaceHref: (url: string) => url,
}));
jest.mock("@/components/navbar", () => ({ Navbar: () => null }));
jest.mock("@/components/help-link", () => ({ HelpLink: () => null }));
jest.mock("@/components/accounts/assistant-connection-handoff", () => ({ AssistantConnectionHandoff: () => null }));
jest.mock("@/components/accounts/instagram-reconnect-dialog", () => ({ InstagramReconnectDialog: () => null }));
jest.mock("@/components/visual/accounts-section", () => ({
  AccountsSection: () => null,
  ConnectingAccountDialog: () => null,
}));
jest.mock("@/hooks/use-billing", () => ({ useWorkspaceReadOnly: () => false }));
jest.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ hasFeature: () => false, isPending: false }) }));
jest.mock("@/hooks/use-accounts", () => ({
  useAccounts: () => ({ data: [], isLoading: false, refetch: async () => ({ data: [] }) }),
}));
jest.mock("@/hooks/use-mutations", () => ({
  useDisconnectAccount: () => ({}),
  useConnectForem: () => ({}),
  useConnectTelegram: () => ({ mutateAsync: mockConnect }),
}));

const id = "98765432-1111-4111-8111-111111111111";
const path = "/schedule?preview=" + id;
function start(platform: string) {
  const owner = previewOwner("owner", null);
  localStorage.setItem(
    PREVIEW_KEY + id,
    JSON.stringify({
      owner,
      expiresAt: Date.now() + 60_000,
      preview: { version: 1, hasMedia: false, variants: [{ platform, message: "Keep this draft", thread: [] }] },
    }),
  );
  requestPreviewSetup(path, platform, owner);
  mockParams = new URLSearchParams({ onboarding: "connect", platform, returnTo: path });
  return render(createElement(AccountsPage));
}
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  jest.clearAllMocks();
});
it.each(["success=true", "error=access_denied"])("keeps the X preview through %s", (query) => {
  const page = start("x");
  expect(sessionStorage.getItem("simplepost:account-connection:return")).toBe(path);
  page.unmount();
  mockParams = new URLSearchParams(query);
  render(createElement(AccountsPage));
  expect(mockRouter.replace.mock.calls.at(-1)?.[0]).toBe(
    path +
      (query.startsWith("success") ? "&connection=returned" : "&connection=cancelled&connectionError=access_denied"),
  );
  expect(sessionStorage.getItem("simplepost:account-connection:return")).toBeNull();
});
it("returns from Telegram when cancelling", () => {
  start("telegram");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(mockRouter.replace).toHaveBeenCalledWith(path + "&connection=cancelled");
});
it("keeps the preview through the manual Telegram success redirect", async () => {
  const page = start("telegram");
  fireEvent.change(screen.getByPlaceholderText(/ABCdef/), { target: { value: "local-test" } });
  fireEvent.change(screen.getByPlaceholderText("-1001234567890"), { target: { value: "local-chat" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalled());
  page.unmount();
  mockParams = new URL(mockRouter.replace.mock.calls[0][0], "https://example.test").searchParams;
  render(createElement(AccountsPage));
  expect(mockRouter.replace.mock.calls.at(-1)?.[0]).toBe(path + "&connection=returned");
});

it("resumes the preview when Back restores the OAuth page from the browser cache", () => {
  start("x");
  fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
  expect(mockRouter.replace).toHaveBeenCalledWith(path + "&connection=cancelled");
  expect(sessionStorage.getItem("simplepost:account-connection:return")).toBeNull();
});
