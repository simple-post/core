/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { Library } from "@/components/media-library/library";
import { MediaUploads } from "@/components/media-library/uploads";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
const originalFetch = globalThis.fetch;
const albums = [
  { id: "trip", name: "Autumn", version: 2, sections: [{ id: "leaves", title: "", _count: { sectionAssets: 3 } }] },
];
const items = ["a", "b", "c"].map((id, order) => ({
  id,
  name: id + ".jpg",
  width: 800,
  height: 1200,
  status: "ready",
  thumbnailUrl: "/" + id,
  url: "/" + id,
  mimeType: "image/jpeg",
  memberships: [{ albumId: "trip", sectionId: "leaves", order }],
}));

function mount(consent: boolean | null = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const fetcher = jest.fn(async (_url: string, options: RequestInit) => {
    const input = JSON.parse(String(options.body));
    const result =
      input.action === "list"
        ? { items, albums, total: 3, ai: { configured: true }, consent }
        : input.action === "conversation"
          ? { messages: [{ id: "answer", role: "assistant", content: "Try the forest photos first." }] }
          : input.action === "prepare"
            ? { url: null, uploadId: "ticket" }
            : { assetId: "new" };
    if (input.action === "consent") consent = input.enabled;
    return { ok: true, json: async () => result };
  });
  globalThis.fetch = fetcher as unknown as typeof fetch;
  window.matchMedia = jest
    .fn()
    .mockReturnValue({ matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() });
  URL.createObjectURL = jest.fn().mockReturnValue("blob:photo");
  URL.revokeObjectURL = jest.fn();
  const view = render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MediaUploads, { userId: "me", children: createElement(Library, {}) }),
    ),
  );
  return { view, actions: () => fetcher.mock.calls.map(([, options]) => JSON.parse(String(options.body)).action) };
}

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

it("keeps the gallery quiet and opens an album-scoped chat from All media", async () => {
  const { actions } = mount();
  await screen.findByText("All media");
  expect(screen.queryByText("Usage")).toBeNull();
  expect(screen.queryByText("Connected apps")).toBeNull();
  expect(screen.queryByText("Turn off")).toBeNull();
  expect(actions()).toEqual(["list"]);
  fireEvent.click(screen.getByRole("button", { name: "Assistant" }));
  await screen.findByText("Try the forest photos first.");
  expect((screen.getByLabelText("Assistant album") as HTMLSelectElement).value).toBe("trip");
  fireEvent.click(screen.getByRole("button", { name: "Close assistant" }));
  expect(screen.queryByRole("complementary")).toBeNull();
});

it("selects a range, then browses the lightbox without losing the selection", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "a.jpg" }));
  fireEvent.click(screen.getByRole("button", { name: "c.jpg" }), { shiftKey: true });
  expect(screen.getByText("3 selected")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Preview b.jpg" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  expect(screen.getByRole("heading", { name: "c.jpg" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  expect(screen.getByText("3 selected")).toBeTruthy();
});

it("shows a local preview but waits for an explicit first-upload choice before transfer", async () => {
  const { view, actions } = mount(null);
  await screen.findByText("All media");
  const input = view.container.querySelector("input[type=file]")!;
  fireEvent.change(input, { target: { files: [new File(["photo"], "new.jpg", { type: "image/jpeg" })] } });
  expect(view.container.querySelector("img[src='blob:photo']")).toBeTruthy();
  expect(actions()).toEqual(["list"]);
  fireEvent.click(await screen.findByText("Upload without AI"));
  await waitFor(() => expect(actions()).toContain("complete"));
  expect(actions().indexOf("consent")).toBeLessThan(actions().indexOf("prepare"));
  expect(screen.queryByText("Enable AI and upload")).toBeNull();
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:photo");
});
