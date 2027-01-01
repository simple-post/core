/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { renderHook, waitFor } from "@testing-library/react";

import { useBillingStatus } from "@/hooks/use-billing";
import { logClientError } from "@/lib/logger/client";
import { QueryClientProvider } from "@/lib/query-client";

const mockRefetch = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ refetch: mockRefetch }) }));
jest.mock("@/lib/i18n/use-ui-copy", () => ({ useUiCopy: () => ({ copy: (s: string) => s }) }));
jest.mock("@/lib/logger/client", () => ({ logClientError: jest.fn() }));

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

it("checks an expired session once for all billing observers without retrying or reporting a crash", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: false, status: 401, json: async () => ({ error: "Sign in again" }) });
  const { result } = renderHook(() => [useBillingStatus(), useBillingStatus()], { wrapper: QueryClientProvider });
  await waitFor(() => expect(result.current[0].error).toMatchObject({ status: 401, message: "Sign in again" }));
  expect(result.current[1].error).toBe(result.current[0].error);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(mockRefetch).toHaveBeenCalledTimes(1);
  expect(mockRefetch).toHaveBeenCalledWith({ query: { disableCookieCache: true } });
  expect(logClientError).not.toHaveBeenCalled();
});

it("keeps plan denials separate from session expiry", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: false, status: 402, json: async () => ({ message: "Plan required" }) });
  const { result } = renderHook(useBillingStatus, { wrapper: QueryClientProvider });
  await waitFor(() => expect(result.current.error).toMatchObject({ status: 402, message: "Plan required" }));
  expect(mockRefetch).not.toHaveBeenCalled();
});
