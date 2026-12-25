/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, render, screen } from "@testing-library/react";

import { AccountOptionsView } from "@/features/platform-options/account-options-view";
import { manualMentions } from "@/features/platform-options/people-tags";
import type { MediaFile } from "@/types";

const account = {
  id: "ig",
  platform: "instagram",
  platformAccountId: "123",
  displayName: "Studio",
  username: "studio",
  email: null,
  canLookupInstagramHandles: true,
};
const props = {
  accounts: [account],
  selectedAccountIds: ["ig"],
  options: { ig: { collaborators: ["friend"] } },
  media: [{ id: "m", type: "image", url: "https://example.com/a.jpg", filename: "a.jpg" } as MediaFile],
  onOptionsChange: jest.fn(),
  loadBoards: jest.fn(),
  loadTikTokCreator: jest.fn(),
};
afterEach(cleanup);

it("keeps the existing collaborator and tag fields for BIGBANG without ENGAGEMENT_ADVANCED", () => {
  render(createElement(AccountOptionsView, { ...props, instagramPublishing: true }));
  expect((screen.getByLabelText("Collaborators") as HTMLInputElement).value).toBe("friend");
  expect(screen.getByText("Photo tags")).toBeTruthy();
  expect(screen.queryByText("Tag someone on media")).toBeNull();
});

it("shows one people editor with the grant and leaves out lookups in embedded editors", () => {
  const outbound = [manualMentions(account)];
  render(createElement(AccountOptionsView, { ...props, instagramPublishing: true, outbound }));
  expect(screen.queryByLabelText("Collaborators")).toBeNull();
  expect((screen.getByLabelText("Instagram collaborator username") as HTMLInputElement).value).toBe("friend");
  expect(screen.getByText("Tag someone on media")).toBeTruthy();
  expect(screen.queryByText("Check professional account")).toBeNull();
});
