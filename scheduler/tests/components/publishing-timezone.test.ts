/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, type ReactNode } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";

import { usePublishingTimeZone } from "@/hooks/use-publishing-timezone";
import { ApiResponseError } from "@/lib/utils/api-response-error";

let mockBilling: { active: boolean; selfHosted?: boolean } | undefined;
jest.mock("@/hooks/use-billing", () => ({ useBillingStatus: () => ({ data: mockBilling }) }));
jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ data: { user: { id: "user" } } }) }));
jest.mock("@/lib/i18n/use-ui-copy", () => ({ useUiCopy: () => ({}) }));

const originalFetch = global.fetch;
beforeEach(() => {
  mockBilling = undefined;
  global.fetch = jest.fn();
});
afterEach(() => {
  global.fetch = originalFetch;
});

function renderZone() {
  const client = new QueryClient();
  return renderHook(usePublishingTimeZone, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children),
  });
}

it.each([{ active: true }, { active: false, selfHosted: true }])(
  "waits for subscription access before syncing the publishing timezone (%j)",
  async (billing) => {
    jest
      .mocked(fetch)
      .mockResolvedValue({ ok: true, json: async () => ({ timeZone: "UTC", timeZoneConfirmed: true }) } as Response);
    const { result, rerender } = renderZone();
    expect(fetch).not.toHaveBeenCalled();
    mockBilling = { active: false };
    rerender();
    expect(fetch).not.toHaveBeenCalled();
    mockBilling = billing;
    rerender();
    await waitFor(() => expect(result.current.data?.timeZone).toBe("UTC"));
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it.each([402, 500])("retains HTTP %s so the logger distinguishes billing from server failures", async (status) => {
  mockBilling = { active: true };
  jest
    .mocked(fetch)
    .mockResolvedValue({ ok: false, status, json: async () => ({ error: "Preferences unavailable" }) } as Response);
  const { result } = renderZone();
  await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiResponseError));
  expect(result.current.error).toMatchObject({ status, message: "Preferences unavailable" });
});
