/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { WorkspaceSwitcher } from "@/components/workspaces/switcher";
import { request, type WorkspaceIndex } from "@/components/workspaces/types";

const mockPush = jest.fn();
const mockParams = new URLSearchParams();
let mockEnabled = true;
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockParams,
  usePathname: () => "/",
}));
jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ data: { user: { id: "signed-in" } } }) }));
jest.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ hasFeature: () => mockEnabled }) }));
jest.mock("@/components/workspaces/types", () => ({
  ...jest.requireActual("@/components/workspaces/types"),
  request: jest.fn(),
}));

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  mockParams.delete("workspace");
  mockEnabled = true;
});
function mount(index: Partial<WorkspaceIndex> = {}) {
  jest.mocked(request).mockResolvedValue({
    personal: { name: "Personal Workspace", color: "none" },
    workspaces: [],
    invites: [],
    ...index,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(createElement(QueryClientProvider, { client }, createElement(WorkspaceSwitcher)));
  return client;
}
it("leaves the ordinary dashboard alone when the rollout is off", () => {
  mockEnabled = false;
  mockParams.set("workspace", "studio");
  mount({ workspaces: [{ id: "studio", name: "Studio", icon: "S", color: "indigo", canManage: true, role: "Admin" }] });
  expect(screen.queryByRole("button")).toBeNull();
  expect(request).not.toHaveBeenCalled();
});
it("lets an eligible personal account create its first workspace", async () => {
  mount();
  fireEvent.keyDown(await screen.findByRole("button", { name: "Switch workspace: Personal Workspace" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Create workspace" }));
  const input = await screen.findByLabelText("Workspace name");
  fireEvent.change(input, { target: { value: "New team" } });
  jest.mocked(request).mockResolvedValueOnce({ id: "new" });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/?workspace=new"));
  await waitFor(() => expect(document.body.style.pointerEvents).not.toBe("none"));
});
it("lets an invited viewer return to Personal without exposing admin settings", async () => {
  mockParams.set("workspace", "studio");
  mount({
    workspaces: [{ id: "studio", role: "Viewer", name: "Studio", icon: "S", color: "indigo", canManage: false }],
  });
  fireEvent.keyDown(await screen.findByRole("button", { name: "Switch workspace: Studio" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Personal Workspace" }));
  expect(mockPush).toHaveBeenCalledWith("/");
  fireEvent.keyDown(screen.getByRole("button", { name: "Switch workspace: Studio" }), { key: "ArrowDown" });
  await screen.findByRole("menuitem", { name: "Personal Workspace" });
  expect(screen.getByRole("menuitem", { name: "Create workspace" })).toBeTruthy();
  expect(screen.queryByTitle("Settings for Studio")).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Workspace settings" })).toBeNull();
});

it("links to the current workspace's settings beside its name and in the menu", async () => {
  mount();
  const toggle = await screen.findByRole("button", { name: "Switch workspace: Personal Workspace" });
  expect(screen.getByRole("link", { name: "Settings for Personal Workspace" }).getAttribute("href")).toBe(
    "/workspaces/settings",
  );
  fireEvent.keyDown(toggle, { key: "ArrowDown" });
  const item = await screen.findByRole("menuitem", { name: "Workspace settings" });
  expect(item.getAttribute("href")).toBe("/workspaces/settings");
});

it("lists full workspace names with roles and opens settings for the selected admin workspace", async () => {
  mockParams.set("workspace", "studio");
  mount({
    workspaces: [
      { id: "studio", role: "Admin", name: "Studio", icon: "S", color: "#b12aba", canManage: true },
      { id: "editorial", role: "Viewer", name: "Editorial", icon: "E", color: "lime", canManage: false },
    ],
  });
  const toggle = await screen.findByRole("button", { name: "Switch workspace: Studio" });
  expect(screen.getByRole("link", { name: "Settings for Studio" }).getAttribute("href")).toBe(
    "/workspaces/settings?workspace=studio",
  );
  fireEvent.keyDown(toggle, { key: "ArrowDown" });
  const studio = await screen.findByRole("menuitem", { name: "Studio" });
  expect(studio.getAttribute("aria-current")).toBe("true");
  expect(studio.textContent).toContain("Admin");
  const editorial = screen.getByRole("menuitem", { name: "Editorial" });
  expect(editorial.getAttribute("aria-current")).toBeNull();
  expect(editorial.textContent).toContain("Viewer");
});
