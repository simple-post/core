/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });

import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { TagSearch } from "@/features/platform-options/instagram-tag-fields";

const original = global.fetch;
afterEach(() => {
  cleanup();
  global.fetch = original;
});
it.each([true, false])("shows the shopping reconnect only for an authorized manager (%s)", async (canConnect) => {
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: false, json: async () => ({ reason: "permission", canConnect, workspaceId: "team" }) });
  render(createElement(TagSearch, { accountId: "account", kind: "product", choose: jest.fn() }));
  fireEvent.click(screen.getByText("Show catalogs"));
  await screen.findByText("Permission required");
  const link = screen.queryByRole("link", { name: "Connect catalog" });
  if (canConnect)
    expect(link?.getAttribute("href")).toBe(
      "/api/connect/instagram?method=facebook&shopping=1&reconnectAccountId=account&workspace=team",
    );
  else expect(link).toBeNull();
  expect(screen.queryByText(/Enter the numeric ID/)).toBeNull();
});

it("shows inventory without presenting unverified products as tag choices", async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ results: [{ id: "15", label: "Studio · Poster · out of stock" }] }),
  });
  const choose = jest.fn();
  render(createElement(TagSearch, { accountId: "account", kind: "product", choose }));
  fireEvent.click(screen.getByText("Check inventory"));
  fireEvent.click(await screen.findByText(/Studio · Poster/));
  expect(choose).not.toHaveBeenCalled();
  expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("kind=inventory"));
});
