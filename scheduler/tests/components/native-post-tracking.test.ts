/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });

import { createElement, Fragment } from "react";

import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { NativePostTracking } from "@/components/accounts/native-post-tracking";
import type { ConnectedAccount } from "@/types";

const eligible = { automaticHours: 24, linkedinEnabled: false, manualAvailableAt: null };
const account = (platform: string, extra?: Partial<ConnectedAccount>) =>
  ({
    id: platform,
    platform,
    nativeTrackingPolicy: eligible,
    nativeTrackingEnabled: true,
    ...extra,
  }) as ConnectedAccount;

function renderAccounts(read: () => ConnectedAccount[], canManage = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function AccountList() {
    const { data = [] } = useQuery({ queryKey: ["accounts", "team"], queryFn: read, initialData: read });
    return createElement(
      Fragment,
      null,
      ...data.map((row) =>
        createElement(NativePostTracking, { key: row.id, account: row, workspaceId: "team", canManage }),
      ),
    );
  }
  return render(createElement(QueryClientProvider, { client, children: createElement(AccountList) }));
}

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

it.each(["facebook", "tiktok", "x", "telegram"])(
  "retains saved history and Stop after a downgrade on %s",
  (platform) => {
    renderAccounts(() => [account(platform, { nativeTrackingPolicy: { ...eligible, automaticHours: null } })]);
    expect(screen.getByText("Post tracking requires Advanced or Pro.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "View tracked posts" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop tracking posts" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Scan now" })).toBeNull();
  },
);

it("keeps LinkedIn disabled and wall-clock scans off Telegram", () => {
  renderAccounts(() => [account("linkedin", { nativeTrackingEnabled: false }), account("telegram")]);
  expect(screen.getByText("LinkedIn post tracking is currently unavailable.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Track native posts" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Scan now" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "View tracked posts" })).toHaveLength(2);
});

it("shows only the saved history action to a read-only workspace member", () => {
  renderAccounts(() => [account("bluesky")], false);
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["View tracked posts"]);
});

it("refreshes open results and the shared manual cooldown across accounts after an explicit scan", async () => {
  let manualAvailableAt: string | null = null;
  let imported = false;
  const fetchMock = jest.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.searchParams.get("workspace")).toBe("team");
    expect(url.pathname.startsWith("/api/v1/accounts/tiktok/native-posts")).toBe(true);
    if (url.pathname.endsWith("/scan")) {
      expect(init?.method).toBe("POST");
      imported = true;
      manualAvailableAt = new Date(Date.now() + 86_400_000).toISOString();
      return { ok: true, json: async () => ({ imported: 1, hasMore: false }) } as Response;
    }
    expect(init?.method).toBe("GET");
    return {
      ok: true,
      json: async () => ({
        posts: imported ? [{ id: "p", message: "New video", publishedAt: new Date().toISOString() }] : [],
        next: null,
      }),
    } as Response;
  });
  global.fetch = fetchMock;
  renderAccounts(() =>
    ["tiktok", "x"].map((platform) => account(platform, { nativeTrackingPolicy: { ...eligible, manualAvailableAt } })),
  );
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole("button", { name: "View tracked posts" })[0]);
  await screen.findByText("No tracked posts yet.");
  fireEvent.click(screen.getAllByRole("button", { name: "Scan now" })[0]);
  await screen.findByText("New video");
  await waitFor(() => {
    expect(screen.getAllByText(/Your next manual scan is available/)).toHaveLength(2);
    expect(
      screen.getAllByRole<HTMLButtonElement>("button", { name: "Scan now" }).every((button) => button.disabled),
    ).toBe(true);
  });
  expect(screen.getByRole("status").textContent).toBe("New posts imported.");
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it.each([
  ["x", "More posts can be checked at the next scheduled scan."],
  ["twitter", "More posts can be checked at the next scheduled scan."],
  ["tiktok", "The scan will continue in the background."],
])("reports when additional history for %s can be checked", async (platform, expected) => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ imported: 1, hasMore: true }) }) as Response);
  renderAccounts(() => [account(platform)]);
  expect(screen.getByText(/up to one automatic scan every 24 hours across all workspaces/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Scan now" }));
  const status = await screen.findByRole("status");
  expect(status.textContent).toBe(expected);
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

it("surfaces provider and overlap errors without reporting a completed scan", async () => {
  global.fetch = jest.fn(
    async () => ({ ok: false, json: async () => ({ error: "Another scan is running." }) }) as Response,
  );
  renderAccounts(() => [account("x")]);
  fireEvent.click(screen.getByRole("button", { name: "Scan now" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Another scan is running.");
  expect(screen.queryByRole("status")).toBeNull();
});
