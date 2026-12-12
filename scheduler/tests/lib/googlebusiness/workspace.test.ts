/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID = "test-client";
import { createElement } from "react";

import { googleBusiness, GOOGLE_BUSINESS_SCOPE } from "@simple-post/sdk/googlebusiness";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import GoogleBusinessPage from "@/app/(protected)/googlebusiness/page";

jest.mock("@/components/navbar", () => ({ Navbar: () => null }));
jest.mock("@/lib/i18n/client", () => {
  const t = (key: string) => key;
  return { useUiTranslation: () => ({ locale: "en", t }) };
});
jest.mock(
  "next/script",
  () =>
    function FakeScript({ onReady }: { onReady: () => void }) {
      const React = jest.requireActual("react");
      React.useEffect(() => {
        onReady();
      }, [onReady]);
      return null;
    },
);
jest.mock("@simple-post/sdk/googlebusiness", () => ({
  ...jest.requireActual("@simple-post/sdk/googlebusiness"),
  googleBusiness: jest.fn(),
}));

afterEach(() => {
  cleanup();
  delete process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID;
});

it("requires a manual Google sign-in, target selection and explicit confirmation before publishing", async () => {
  const revoke = jest.fn();
  const initTokenClient = jest.fn(({ callback }) => ({
    requestAccessToken: () => callback({ scope: GOOGLE_BUSINESS_SCOPE, access_token: "test-token", expires_in: 3600 }),
  }));
  Object.defineProperty(window, "google", {
    value: { accounts: { oauth2: { initTokenClient, revoke } } },
    configurable: true,
  });
  const request = jest.mocked(googleBusiness);
  request
    .mockResolvedValueOnce({
      action: "accounts",
      accounts: [{ title: "Account", accountId: "123", type: "PERSONAL" }],
      nextCursor: undefined,
    })
    .mockResolvedValueOnce({
      action: "locations",
      locations: [{ title: "Cafe", locationId: "456", storeCode: "A1" }],
      nextCursor: undefined,
    })
    .mockResolvedValueOnce({
      action: "publish",
      post: {
        postId: "post-1",
        state: "PROCESSING",
        summary: "Fresh coffee",
        scheduledTime: undefined,
        createdAt: undefined,
        url: undefined,
      },
    });
  render(createElement(GoogleBusinessPage));
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText("continueGoogle"));
  expect(initTokenClient).toHaveBeenCalledWith(
    expect.objectContaining({ scope: GOOGLE_BUSINESS_SCOPE, include_granted_scopes: false }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "accounts" }));
  fireEvent.click(await screen.findByRole("button", { name: /Account · 123/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Cafe/ }));
  fireEvent.change(await screen.findByLabelText("message"), { target: { value: "Fresh coffee" } });
  fireEvent.click(screen.getByText("preview"));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Post" }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(request.mock.calls[2][1]).toMatchObject({
    action: "publish",
    update: { summary: "Fresh coffee" },
    accountId: "123",
    locationId: "456",
    confirmed: true,
  });
  await screen.findByText(/PROCESSING/);
  fireEvent.click(screen.getByRole("button", { name: "disconnect" }));
  expect(revoke).toHaveBeenCalledWith("test-token", expect.any(Function));
  expect(screen.queryByText(/PROCESSING/)).toBeNull();
});
