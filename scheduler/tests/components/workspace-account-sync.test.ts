/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { act, renderHook, waitFor } from "@testing-library/react";

import { callTool } from "@/mcp-ui/extensions/host";
import { useWorkspaceAccounts } from "@/mcp-ui/extensions/use-workspace-accounts";

import type { App } from "@modelcontextprotocol/ext-apps";

jest.mock("@/mcp-ui/extensions/host", () => ({ callTool: jest.fn() }));

const app = {} as App;
const absent = { accounts: [], connectionLinks: [] };
const connected = {
  accounts: [{ accountId: "connected-account", platform: "bluesky" }],
  connectionLinks: [{ platform: "bluesky", url: "https://simplepost.example/connect" }],
};

beforeEach(() => {
  jest.resetAllMocks();
});

it("checks the live account list on mount and again when the user returns from a browser connection", async () => {
  jest.mocked(callTool).mockResolvedValueOnce(absent).mockResolvedValueOnce(connected);
  const { result } = renderHook(() => useWorkspaceAccounts(app, true, false));

  expect(result.current.data).toBeUndefined();
  await waitFor(() => expect(result.current.data).toEqual(absent));
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() => expect(result.current.data).toEqual(connected));
  expect(callTool).toHaveBeenNthCalledWith(1, app, "list_accounts");
  expect(callTool).toHaveBeenNthCalledWith(2, app, "list_accounts");
});

it("preserves verified destinations if an account refresh fails", async () => {
  jest.mocked(callTool).mockResolvedValueOnce(connected).mockRejectedValueOnce(new Error("Unavailable"));
  const { result } = renderHook(() => useWorkspaceAccounts(app, true, false));

  await waitFor(() => expect(result.current.data).toEqual(connected));
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.failed).toBe(true);
  expect(result.current.data).toEqual(connected);
});
