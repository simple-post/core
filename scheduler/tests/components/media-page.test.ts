/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });

import { createElement } from "react";

import { cleanup, render, screen } from "@testing-library/react";

import MediaPage from "@/app/(protected)/media/page";
import { MediaContext } from "@/components/partner-context";

let mockEnabled = true;
let mockWorkspace: string | null = null;
jest.mock("@/hooks/use-features", () => ({
  useFeatures: () => ({ hasFeature: () => mockEnabled, isPending: false }),
}));
jest.mock("@/hooks/use-workspace-scope", () => ({
  useWorkspaceScope: () => ({ requested: mockWorkspace, id: mockWorkspace }),
}));
jest.mock("@/components/navbar", () => ({ Navbar: () => null }));
jest.mock("@/components/media-library/library", () => ({ Library: () => "Library mounted" }));

function page(workspaceId: string | null) {
  return createElement(MediaContext.Provider, {
    value: { userId: "me", workspaceId, Picker: () => null, save: jest.fn() },
    children: createElement(MediaPage),
  });
}

afterEach(() => {
  cleanup();
  mockWorkspace = null;
  mockEnabled = true;
});

it("waits for the layout upload provider when the page receives its grant first", () => {
  const view = render(createElement(MediaPage));
  expect(screen.queryByText("Library mounted")).toBeNull();
  expect(screen.getByText("Loading…")).toBeTruthy();
  view.rerender(page(null));
  expect(screen.getByText("Library mounted")).toBeTruthy();
});

it("never mounts the team library in a personal upload queue", () => {
  mockWorkspace = "team";
  const view = render(page(null));
  expect(screen.queryByText("Library mounted")).toBeNull();
  view.rerender(page("team"));
  expect(screen.getByText("Library mounted")).toBeTruthy();
});

it("keeps unavailable access distinct from a pending provider", () => {
  mockEnabled = false;
  render(createElement(MediaPage));
  expect(screen.getByText("Media is unavailable.")).toBeTruthy();
});
