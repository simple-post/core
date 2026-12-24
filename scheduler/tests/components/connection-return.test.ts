/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import AccountsPage from "@/app/(protected)/accounts/page";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockParams = new URLSearchParams();
const mockClient = { invalidateQueries: jest.fn() };
const mockAccounts = [
  { id: "account", platform: "youtube", username: "studio", displayName: "Studio", createdAt: "2026-12-01T00:00:00Z" },
];
jest.mock("next/navigation", () => ({ useSearchParams: () => mockParams, useRouter: () => mockRouter }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => mockClient }));
jest.mock("@/lib/query-client", () => ({ queryKeys: {} }));
jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ data: { user: { id: "owner" } } }) }));
jest.mock("@/components/workspaces/switcher", () => ({
  useWorkspaceIndex: () => ({ id: null }),
  workspaceHref: (url: string) => url,
}));
jest.mock("@/components/navbar", () => ({ Navbar: () => null }));
jest.mock("@/components/help-link", () => ({ HelpLink: () => null }));
jest.mock("@/components/feedback/feedback-prompt-host", () => ({ FeedbackPromptHost: () => null }));
jest.mock("@/components/accounts/assistant-connection-handoff", () => ({ AssistantConnectionHandoff: () => null }));
jest.mock("@/components/accounts/instagram-reconnect-dialog", () => ({ InstagramReconnectDialog: () => null }));
jest.mock("@/components/visual/accounts-section", () => ({
  AccountsSection: () => null,
  ConnectingAccountDialog: () => null,
}));
jest.mock("@/hooks/use-billing", () => ({ useWorkspaceReadOnly: () => false }));
jest.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ hasFeature: () => false, isPending: false }) }));
jest.mock("@/hooks/use-accounts", () => ({
  useAccounts: () => ({ data: mockAccounts, isLoading: false, refetch: async () => ({ data: mockAccounts }) }),
}));
jest.mock("@/hooks/use-mutations", () => ({
  useDisconnectAccount: () => ({}),
  useConnectForem: () => ({}),
  useConnectTelegram: () => ({}),
}));

const RETURN_KEY = "simplepost:account-connection:return";
function returnFromProvider(destination: string) {
  window.sessionStorage.setItem(RETURN_KEY, destination);
  mockParams = new URLSearchParams({ success: "true", platform: "youtube" });
  return render(createElement(AccountsPage));
}
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  jest.useRealTimers();
  jest.clearAllMocks();
});

it("leads from a first connection to the composer", () => {
  returnFromProvider("/");
  expect(screen.getByRole("heading", { name: "YouTube connected" })).toBeTruthy();
  const write = screen.getByRole("button", { name: "Write your first post" });
  expect(document.activeElement).toBe(write);
  fireEvent.click(write);
  expect(mockRouter.replace).toHaveBeenCalledWith("/schedule");
});

it("keeps the setup guide one click away", () => {
  returnFromProvider("/");
  fireEvent.click(screen.getByRole("button", { name: "Continue setup" }));
  expect(mockRouter.replace).toHaveBeenCalledWith("/", { scroll: false });
});

it("waits for a choice instead of moving on by itself", () => {
  returnFromProvider("/");
  act(() => {
    jest.advanceTimersByTime(60_000);
  });
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Write your first post" })).toBeTruthy();
});

it("returns additional connections to Accounts without the first-post screen", () => {
  returnFromProvider("/accounts");
  expect(screen.queryByRole("button", { name: "Write your first post" })).toBeNull();
  expect(mockRouter.replace).toHaveBeenCalledWith("/accounts", { scroll: false });
});
