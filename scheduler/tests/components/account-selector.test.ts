/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { AccountSelector } from "@/components/account-selector";

const mockAccounts = ["youtube", "instagram", "threads"].map((platform) => ({
  id: platform,
  platform,
  displayName: "Wildflower Studio",
  username: "wildflowerstudio",
}));
jest.mock("@/hooks/use-accounts", () => ({ useAccounts: () => ({ data: mockAccounts }) }));
jest.mock("@/components/account-avatar", () => ({ AccountAvatar: () => null }));
afterEach(cleanup);

it("distinguishes the same handle across platforms, including accounts with a different display name", () => {
  const onSelectionChange = jest.fn();
  render(createElement(AccountSelector, { layout: "row", selectedAccountIds: ["youtube"], onSelectionChange }));
  for (const name of [
    "YouTube: Wildflower Studio (wildflowerstudio)",
    "Instagram: @wildflowerstudio",
    "Threads: @wildflowerstudio",
  ]) {
    const button = screen.getByRole("button", { name });
    expect(button.title).toBe(name);
    expect(button.textContent).toBe("wildflowerstudio");
  }
  fireEvent.click(screen.getByRole("button", { name: "Threads: @wildflowerstudio" }));
  expect(onSelectionChange).toHaveBeenCalledWith(["youtube", "threads"]);
});
