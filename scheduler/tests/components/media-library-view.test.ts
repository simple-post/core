/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { Library } from "@/components/media-library/library";
import { Thumbnail } from "@/components/media-library/thumbnail";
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

type Coverage = (albumId?: string) => { ready: number; pending: number; missing: number; failed: number };

function mount(
  consent: boolean | null = true,
  prepare?: () => Promise<void>,
  listAlbum?: () => Promise<void>,
  pageSize?: number,
  coverage?: Coverage,
  monthlyRemaining = 20,
  queueError?: string,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let repaired = !coverage;
  let chat = "idle";
  const fetcher = jest.fn(async (_url: string, options: RequestInit) => {
    if (!options?.body) return { ok: true, json: async () => [] };
    const input = JSON.parse(String(options.body));
    if (input.action === "dayList" || input.action === "status") return { ok: true, json: async () => [] };
    if (input.action === "daySave") return { ok: true, json: async () => ({ ...input, revision: input.revision + 1 }) };
    if (input.action === "dayAgent")
      return {
        ok: true,
        json: async () => ({
          answer: "Picked the second photo.",
          plan: {
            ...input.plan,
            rows: input.plan.rows.map((r: object, i: number) => (i === 0 ? { ...r, assetIds: ["b"] } : r)),
          },
        }),
      };
    if (input.action === "analyze") {
      if (queueError) return { ok: false, json: async () => ({ error: queueError }) };
      if (input.missingOnly && input.albumId === undefined) repaired = true;
      return { ok: true, json: async () => ({ total: 1 }) };
    }
    if (input.action === "describe")
      return { ok: true, json: async () => ({ description: input.description || null }) };
    if (input.action === "list" && input.albumId) await listAlbum?.();
    if (input.action === "prepare") await prepare?.();
    if (input.action === "usage")
      return {
        ok: true,
        json: async () => ({
          counts: { a: { published: 1, scheduled: 0 }, b: { published: 0, scheduled: 1 } },
          history: [{ id: "abc", platforms: ["x"], date: "2026-03-01", status: "published", message: "Hike" }],
        }),
      };
    if (input.action === "sort") {
      chat = "pending";
      return { ok: true, json: async () => ({ jobId: "search-job" }) };
    }
    if (input.action === "preview") {
      chat = "answered";
      return { ok: true, json: async () => ({ status: "answered" }) };
    }
    if (input.action === "conversation" && chat !== "idle")
      return {
        ok: true,
        json: async () =>
          chat === "pending"
            ? { jobId: "search-job", messages: [] }
            : {
                jobId: null,
                messages: [
                  {
                    id: "underground",
                    role: "assistant",
                    content: "Two likely cave photos.",
                    matches: { jobId: "search-job", filterView: true },
                  },
                ],
              },
      };
    if (input.action === "discover" && input.mode === "assistant")
      return {
        ok: true,
        json: async () => ({
          mode: "assistant",
          ids: input.albumId === "trip" && input.messageId === "underground" ? ["b", "c"] : [],
        }),
      };
    if (input.action === "discover")
      return {
        ok: true,
        json: async () =>
          input.mode === "duplicates"
            ? { mode: "duplicates", groups: [["a", "b"]] }
            : { mode: "semantic", ids: input.query ? ["c", "a"] : ["a", "b", "c"] },
      };
    const result =
      input.action === "list"
        ? {
            items: (input.albumId && pageSize ? items.slice(input.offset, input.offset + pageSize) : items).map(
              (item, i) => ({ ...item, analysisState: i || repaired ? "ready" : "missing" }),
            ),
            coverage: !repaired && coverage ? coverage(input.albumId) : { ready: 3, missing: 0, failed: 0, pending: 0 },
            albums,
            total: 3,
            ai: { configured: true, monthlyRemaining },
            consent,
          }
        : input.action === "conversation"
          ? { messages: [{ id: "answer", role: "assistant", content: "Try the forest photos first." }] }
          : input.action === "prepare"
            ? { url: null, uploadId: "ticket" }
            : { assetId: "new" };
    if (input.action === "consent") consent = input.enabled;
    return { ok: true, json: async () => result };
  });
  globalThis.fetch = fetcher as unknown as typeof fetch;
  window.scrollTo = jest.fn();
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
  return {
    view,
    client,
    requests: () =>
      fetcher.mock.calls.flatMap(([, options]) => (options?.body ? [JSON.parse(String(options.body))] : [])),
    actions: () =>
      fetcher.mock.calls.flatMap(([, options]) => (options?.body ? [JSON.parse(String(options.body)).action] : [])),
  };
}

function mountWithAnalysis(coverage: Coverage, remaining = 20, queueError?: string) {
  return mount(true, undefined, undefined, undefined, coverage, remaining, queueError);
}

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

it("keeps the gallery quiet and opens an album-scoped chat from All media", async () => {
  const { actions } = mount();
  await screen.findByRole("navigation", { name: "Albums" });
  expect(screen.queryByText("Usage")).toBeNull();
  expect(screen.queryByText("Connected apps")).toBeNull();
  expect(screen.queryByText("Turn off")).toBeNull();
  expect(actions()).toContain("list");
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
  await screen.findByRole("navigation", { name: "Albums" });
  const input = view.container.querySelector("input[type=file]")!;
  fireEvent.change(input, { target: { files: [new File(["photo"], "new.jpg", { type: "image/jpeg" })] } });
  expect(view.container.querySelector("img[src='blob:photo']")).toBeTruthy();
  expect(actions()).not.toContain("prepare");
  fireEvent.click(await screen.findByText("Upload without AI"));
  await waitFor(() => expect(actions()).toContain("complete"));
  expect(actions().indexOf("consent")).toBeLessThan(actions().indexOf("prepare"));
  expect(screen.queryByText("Enable AI and upload")).toBeNull();
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:photo");
});

it("shows usage and filters the whole selection before fetching ordered thumbnails", async () => {
  const { actions } = mount();
  const filter = await screen.findByLabelText("Filter all media");
  expect(actions()).not.toContain("discover");
  fireEvent.change(filter, { target: { value: "unused" } });
  await waitFor(() => expect(screen.queryByRole("button", { name: "a.jpg" })).toBeNull());
  await screen.findByRole("button", { name: "c.jpg" });
  fireEvent.change(filter, { target: { value: "duplicates" } });
  await screen.findByText("Match group 1");
  expect(screen.queryByRole("button", { name: "c.jpg" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Preview a.jpg" }));
  fireEvent.click(screen.getByRole("button", { name: "Post history · 1" }));
  const link = await screen.findByRole("link", { name: /Hike/ });
  expect(link.getAttribute("href")).toBe("/posts/abc");
});
it("only submits a search on demand and preserves relevance order", async () => {
  const { actions, view } = mount();
  fireEvent.change(await screen.findByLabelText("Search all media"), { target: { value: "trees" } });
  expect(actions()).not.toContain("discover");
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  await waitFor(() =>
    expect(
      Array.from(view.container.querySelectorAll<HTMLElement>("[data-asset]"), (node) => node.dataset.asset),
    ).toEqual(["c", "a"]),
  );
  fireEvent.click(screen.getByRole("button", { name: "a.jpg" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  expect(screen.queryByText("1 selected")).toBeNull();
});

it("keeps a stable transfer total while previews finish and workers take the next file", async () => {
  const releases: Array<() => void> = [];
  const { view } = mount(true, () => new Promise<void>((resolve) => releases.push(resolve)));
  await screen.findByRole("navigation", { name: "Albums" });
  const files = Array.from({ length: 4 }, (_, i) => new File(["photo"], i + ".jpg", { type: "image/jpeg" }));
  fireEvent.change(view.container.querySelector("input[type=file]")!, { target: { files } });
  await screen.findByText("4 of 4 left");
  expect(releases).toHaveLength(3);
  releases.shift()!();
  await screen.findByText("3 of 4 left");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("1");
  for (const release of releases) release();
  await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
});

it("automatically loads every album page without a Show more click", async () => {
  const { actions } = mount(true, undefined, undefined, 1);
  fireEvent.click(await screen.findByRole("button", { name: /Autumn/ }));
  await screen.findByRole("heading", { name: /Autumn/ });
  await waitFor(() => expect(actions().filter((a) => a === "list")).toHaveLength(4));
  for (const id of ["a", "b", "c"]) expect(await screen.findByRole("button", { name: id + ".jpg" })).toBeTruthy();
  expect(screen.queryByText("Show more")).toBeNull();
});

it("keeps the previous grid and sidebars while switching albums", async () => {
  let finish!: () => void;
  mount(
    true,
    undefined,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const nav = await screen.findByRole("navigation", { name: "Albums" });
  const photo = screen.getByRole("button", { name: "a.jpg" });
  fireEvent.click(screen.getByRole("button", { name: /Autumn/ }));
  await screen.findByText("Loading album…");
  expect(photo.isConnected).toBe(true);
  expect(nav.isConnected).toBe(true);
  finish();
  await waitFor(() => expect(screen.queryByText("Loading album…")).toBeNull());
  expect(nav.isConnected).toBe(true);
});

it("shows usage on each tile and saves or removes a description in the preview", async () => {
  const { actions } = mount();
  const tile = (name: string) => screen.getByRole("button", { name }).closest("[data-asset]")!;
  await screen.findByRole("button", { name: "a.jpg" });
  await waitFor(() => expect(tile("a.jpg").textContent).toContain("Published"));
  expect(tile("b.jpg").textContent).toContain("Scheduled");
  expect(tile("c.jpg").textContent).toContain("Unused");
  const button = (name: string) => screen.getByRole("button", { name });
  const field = () => screen.getByRole("textbox", { name: "Photo description" });
  fireEvent.click(button("Preview a.jpg"));
  fireEvent.click(button("Add description"));
  fireEvent.keyDown(field(), { key: "ArrowRight" });
  fireEvent.change(field(), { target: { value: "  Evening light  " } });
  fireEvent.click(button("Save description"));
  await screen.findByRole("button", { name: "Edit description" });
  expect(screen.getByText("Evening light")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "a.jpg" })).toBeTruthy();
  fireEvent.click(button("Edit description"));
  expect((field() as HTMLTextAreaElement).value).toBe("Evening light");
  fireEvent.change(field(), { target: { value: "" } });
  fireEvent.click(button("Remove description"));
  await screen.findByText("Add description");
  expect(actions().filter((action) => action === "describe")).toHaveLength(2);
});

it("marks AI coverage and repairs missing originals across albums only on request", async () => {
  const { actions } = mountWithAnalysis(() => ({
    ready: 2,
    missing: 1,
    pending: 0,
    failed: 0,
  }));
  const action = await screen.findByRole("button", { name: "Analyze missing" });
  expect(screen.getAllByTitle("Analyzed with AI")).toHaveLength(2);
  expect(screen.getByText("Not analyzed with AI").classList.contains("sr-only")).toBe(true);
  expect(screen.getAllByTitle("Analyzed with AI")[0].textContent).toBe("");
  expect(actions()).not.toContain("analyze");
  fireEvent.click(action);
  await waitFor(() => expect(screen.getAllByTitle("Analyzed with AI")).toHaveLength(3));
  expect(screen.queryByText("Analyze missing")).toBeNull();
  expect(actions().filter((a) => a === "analyze")).toHaveLength(1);
});

it("filters the open album on a new assistant search and lets the user restore or reopen the result", async () => {
  const { actions } = mount();
  fireEvent.click(await screen.findByRole("button", { name: /Autumn/ }));
  await waitFor(() => expect(screen.queryByLabelText("Assistant album")).toBeNull());
  fireEvent.change(await screen.findByLabelText("Message the assistant"), {
    target: { value: "Show photos likely taken underground" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Two likely cave photos.");
  await screen.findByText("Assistant matches · Autumn · 2");
  expect(screen.queryByRole("button", { name: "a.jpg" })).toBeNull();
  expect(screen.getByRole("button", { name: "b.jpg" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "c.jpg" })).toBeTruthy();
  expect(screen.queryByText("Apply changes")).toBeNull();
  fireEvent.change(screen.getByLabelText("Filter all media"), { target: { value: "unused" } });
  await screen.findByText("Assistant matches · Autumn · 1");
  fireEvent.click(screen.getByText("Clear assistant filter"));
  await screen.findByRole("button", { name: "a.jpg" });
  expect(screen.queryByLabelText("Assistant album")).toBeNull();
  fireEvent.click(screen.getByText("Show matches"));
  await screen.findByText("Assistant matches · Autumn · 2");
  expect(actions().filter((a) => a === "sort")).toHaveLength(1);
  expect(actions()).not.toContain("apply");
  fireEvent.click(await screen.findByRole("button", { name: "Use in post series" }));
  await screen.findByRole("dialog");
  expect(screen.getByText(/2 selected/)).toBeTruthy();
  expect(actions()).not.toContain("create");
});

it("narrows the current usage filter and restores it when the assistant filter is cleared", async () => {
  mount();
  fireEvent.change(await screen.findByLabelText("Filter all media"), { target: { value: "published" } });
  await screen.findByText("Results across all albums");
  fireEvent.change(screen.getByLabelText("Message the assistant"), { target: { value: "Show underground shots" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Assistant matches · Autumn · 0");
  expect(screen.getByText("No matching files.")).toBeTruthy();
  fireEvent.click(screen.getByText("Restore previous view"));
  await screen.findByRole("button", { name: "a.jpg" });
  expect(screen.queryByRole("button", { name: "b.jpg" })).toBeNull();
});

it("replaces a photo in place only after explicit confirmation", async () => {
  const { PhotoPicker } = await import("@/components/media-library/photo-picker");
  const save = jest.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  globalThis.fetch = jest.fn(async () => ({
    ok: true,
    json: async () => ({ items, total: 3 }),
  })) as unknown as typeof fetch;
  const photos = items.map((item) => ({ ...item, analysis: null, pending: false }));
  render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(PhotoPicker, {
        albumId: "trip",
        title: "Choose",
        current: photos.slice(0, 2),
        confirm: "Use photos",
        close: jest.fn(),
        save,
      }),
    ),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Swap a.jpg" }));
  fireEvent.click(await screen.findByRole("button", { name: "c.jpg" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Use photos" }));
  expect(save).toHaveBeenCalledWith([expect.objectContaining({ id: "c" }), expect.objectContaining({ id: "b" })]);
});

it("moves picks between days and groups just the selection without editing the gallery", async () => {
  const { actions } = mount();
  fireEvent.click(await screen.findByRole("button", { name: /Autumn/ }));
  await waitFor(() => expect(screen.queryByLabelText("Assistant album")).toBeNull());
  fireEvent.click(screen.getAllByRole("button", { name: "Create Post Series" })[0]);
  expect(((await screen.findByLabelText("Album")) as HTMLSelectElement).value).toBe("trip");
  expect(screen.queryByLabelText("Photos per day")).toBeNull();
  expect(screen.queryByLabelText("Days")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Choose photos" }));
  await screen.findByRole("button", { name: /Day 1/ });
  fireEvent.click(screen.getByRole("button", { name: "Add day" }));
  fireEvent.click(screen.getByRole("button", { name: "c.jpg" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove day" }));
  expect(screen.queryByRole("button", { name: /^Day 4/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Day 1/ }));
  fireEvent.click(screen.getByRole("button", { name: "a.jpg" }));
  fireEvent.click(screen.getByRole("button", { name: /^Day 2/ }));
  fireEvent.click(screen.getByRole("button", { name: "a.jpg, Day 1, photo 1" }));
  expect(screen.getByRole("button", { name: "a.jpg, Day 2, photo 1" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Message the assistant"), {
    target: { value: "Choose a photo for day one." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Picked the second photo.");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  expect(screen.getByRole("button", { name: "Save drafts" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Schedule" })).toBeTruthy();
  expect(screen.queryByLabelText("Delivery")).toBeNull();
  expect(screen.getByRole("button", { name: "b.jpg, Day 1, photo 1" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "c.jpg" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "All photos" }));
  expect(screen.getByRole("button", { name: "c.jpg" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save and close series" }));
  await screen.findByRole("button", { name: "a.jpg" });
  expect(actions().filter((a) => a === "daySave")).toHaveLength(2);
  expect(actions()).not.toContain("create");
  expect(actions()).not.toContain("file");
  expect(actions()).not.toContain("regroup");
});

it("keeps a loaded thumbnail across URL rotation and updates a changed image", () => {
  const thumb = (url: string) =>
    createElement(Thumbnail, { item: { ...items[0], thumbnailUrl: url } as Parameters<typeof Thumbnail>[0]["item"] });
  const { container, rerender } = render(thumb("/a?signature=first"));
  const img = container.querySelector("img")!;
  fireEvent.load(img);
  rerender(thumb("/a?signature=second"));
  expect(img.getAttribute("src")).toBe("/a?signature=first");
  rerender(thumb("/b?signature=third"));
  expect(img.getAttribute("src")).toBe("/b?signature=third");
});

it("can cancel deletion or abandon an open draft without autosaving edits or removing its photos", async () => {
  const { actions } = mount();
  fireEvent.click(await screen.findByRole("button", { name: /Autumn/ }));
  await waitFor(() => expect(screen.queryByLabelText("Assistant album")).toBeNull());
  fireEvent.click(screen.getAllByRole("button", { name: "Create Post Series" })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Choose photos" }));
  const remove = await screen.findByRole("button", { name: "Delete series" });
  fireEvent.click(screen.getByRole("button", { name: "a.jpg" }));
  fireEvent.click(remove);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(actions()).not.toContain("dayDelete");
  fireEvent.click(remove);
  fireEvent.click(await screen.findByRole("button", { name: "Delete series" }));
  await screen.findByRole("button", { name: "a.jpg" });
  expect(screen.queryByRole("button", { name: "Save and close series" })).toBeNull();
  expect(actions().filter((a) => a === "dayDelete")).toHaveLength(1);
  expect(actions().filter((a) => a === "daySave")).toHaveLength(1);
  expect(actions()).not.toContain("deleteAlbum");
  expect(actions()).not.toContain("remove");
});

it("checks just the assistant target and queues only missing files in that album from All media", async () => {
  const { requests, actions } = mountWithAnalysis((albumId) =>
    albumId ? { ready: 1, missing: 1, failed: 1, pending: 0 } : { ready: 26, missing: 4, failed: 1, pending: 0 },
  );
  const analyze = await screen.findByRole("button", { name: "Analyze all" });
  expect(screen.getByText("1 of 3 analyzed")).toBeTruthy();
  expect(screen.queryByLabelText("Message the assistant")).toBeNull();
  expect(actions()).not.toContain("analyze");
  fireEvent.click(analyze);
  await waitFor(() =>
    expect(requests().filter((r) => r.action === "analyze")).toEqual([
      { action: "analyze", albumId: "trip", missingOnly: true },
    ]),
  );
});

it("blocks series chat during analysis but lets the user continue and keeps progress visible", async () => {
  const { actions } = mountWithAnalysis(() => ({
    ready: 1,
    pending: 2,
    missing: 0,
    failed: 0,
  }));
  fireEvent.click(await screen.findByRole("button", { name: /Autumn/ }));
  await waitFor(() => expect(screen.queryByLabelText("Assistant album")).toBeNull());
  fireEvent.click(screen.getAllByRole("button", { name: "Create Post Series" })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Choose photos" }));
  await screen.findByRole("button", { name: /Day 1/ });
  expect(screen.queryByLabelText("Message the assistant")).toBeNull();
  expect(screen.queryByText("Analyze all")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue without analysis" }));
  expect(screen.getByLabelText("Message the assistant")).toBeTruthy();
  expect(screen.getByRole("progressbar", { name: "Album analysis" }).getAttribute("aria-valuenow")).toBe("1");
  expect(actions()).not.toContain("analyze");
  fireEvent.click(screen.getByRole("button", { name: "Close assistant" }));
  expect(screen.getByRole("progressbar", { name: "Album analysis" }).getAttribute("aria-valuemax")).toBe("3");
});

it("unlocks the album assistant automatically after the last file finishes", async () => {
  let ready = 1;
  const { client, actions } = mountWithAnalysis(() => ({
    ready,
    pending: 3 - ready,
    missing: 0,
    failed: 0,
  }));
  fireEvent.click(await screen.findByRole("button", { name: /Autumn/ }));
  await waitFor(() => expect(screen.queryByLabelText("Assistant album")).toBeNull());
  await screen.findByText("1 of 3 analyzed");
  ready = 2;
  await client.invalidateQueries({ queryKey: ["media-library"] });
  await screen.findByText("2 of 3 analyzed");
  ready = 3;
  await client.invalidateQueries({ queryKey: ["media-library"] });
  await screen.findByLabelText("Message the assistant");
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(actions()).not.toContain("analyze");
});

it("respects the remaining quota and keeps the assistant accessible after a queue error", async () => {
  const { actions } = mountWithAnalysis(
    () => ({ ready: 0, pending: 0, missing: 3, failed: 0 }),
    1,
    "Please retry analysis.",
  );
  const analyze = await screen.findByRole("button", { name: "Analyze 1 file" });
  expect(screen.queryByText("Analyze all")).toBeNull();
  fireEvent.click(analyze);
  await screen.findByText("Please retry analysis.");
  expect(analyze.hasAttribute("disabled")).toBe(false);
  fireEvent.click(screen.getByText("Continue without analysis"));
  await screen.findByLabelText("Message the assistant");
  expect(actions().filter((a) => a === "analyze")).toHaveLength(1);
});

it("does not block a complete album when other albums still need analysis", async () => {
  mountWithAnalysis((albumId) =>
    albumId ? { ready: 3, missing: 0, pending: 0, failed: 0 } : { ready: 3, missing: 6, pending: 0, failed: 0 },
  );
  await screen.findByLabelText("Message the assistant");
  expect(screen.queryByText("Continue without analysis")).toBeNull();
});

async function openSeriesChat() {
  fireEvent.click(await screen.findByRole("button", { name: /Autumn/ }));
  await waitFor(() => expect(screen.queryByLabelText("Assistant album")).toBeNull());
  fireEvent.click(screen.getAllByRole("button", { name: "Create Post Series" })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Choose photos" }));
  await screen.findByRole("button", { name: /Day 1/ });
}

it.each(["dayAgent", "sort"])(
  "shows the outgoing %s message and pending reply before the server responds",
  async (action) => {
    mount();
    await (action === "dayAgent" ? openSeriesChat() : screen.findByText("Try the forest photos first."));
    const fetcher = globalThis.fetch;
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    globalThis.fetch = async (url, options) => {
      if (options?.body && JSON.parse(String(options.body)).action === action) await wait;
      return fetcher(url, options);
    };
    const input = screen.getByLabelText("Message the assistant") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Show me the coast." } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(input.value).toBe("");
    expect(screen.getAllByText("Show me the coast.")).toHaveLength(1);
    expect(screen.getByText("Looking through the album…")).toBeTruthy();
    expect(
      screen.getByText("Looking through the album…").closest("li")?.querySelector('[data-slot="avatar"]'),
    ).toBeTruthy();
    release();
    await screen.findByText(action === "dayAgent" ? "Picked the second photo." : "Two likely cave photos.");
    expect(screen.queryByText("Looking through the album…")).toBeNull();
  },
);
it("restores a failed series request and dismisses its pending reply", async () => {
  mount();
  await openSeriesChat();
  const input = screen.getByLabelText("Message the assistant") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "Choose scenery" } });
  const fetcher = globalThis.fetch;
  globalThis.fetch = async (url, options) =>
    options?.body && JSON.parse(String(options.body)).action === "dayAgent"
      ? ({ ok: false, json: async () => ({ error: "Please retry" }) } as Response)
      : fetcher(url, options);
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(input.value).toBe("Choose scenery"));
  expect(screen.queryByText("Looking through the album…")).toBeNull();
});
it("removes whole days from Preview and allows undo without touching the album", async () => {
  const { actions } = mount();
  await openSeriesChat();
  fireEvent.click(screen.getByRole("button", { name: "a.jpg" }));
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  const remove = (day: number) => screen.getByRole("button", { name: "Remove day " + day });
  fireEvent.click(remove(2));
  expect(screen.queryByRole("button", { name: "Remove day 3" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Undo selection" }));
  expect(remove(3)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove empty days" }));
  expect(screen.queryByRole("button", { name: /^Remove day/ })).toBeNull();
  expect(screen.getByRole("button", { name: "a.jpg, Day 1, photo 1" })).toBeTruthy();
  expect(actions()).not.toContain("remove");
});

function override(action: string, body: object) {
  const fetcher = globalThis.fetch;
  globalThis.fetch = async (url, options) =>
    options?.body && JSON.parse(String(options.body)).action === action
      ? ({ ok: true, json: async () => body } as Response)
      : fetcher(url, options);
}

it("keeps chosen files when the first-upload question is dismissed, until the upload is cancelled", async () => {
  const { view, actions } = mount(null);
  await screen.findByRole("navigation", { name: "Albums" });
  const input = view.container.querySelector("input[type=file]")!;
  fireEvent.change(input, { target: { files: [new File(["photo"], "new.jpg", { type: "image/jpeg" })] } });
  const dialog = await screen.findByRole("dialog");
  fireEvent.keyDown(dialog, { key: "Escape" });
  fireEvent.pointerDown(document.body);
  fireEvent.click(document.body);
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(view.container.querySelector("img[src='blob:photo']")).toBeTruthy();
  expect(view.container.textContent).toContain("Waiting for your choice");
  expect(view.container.textContent).not.toContain("Uploading");
  fireEvent.click(screen.getByRole("button", { name: "Cancel upload" }));
  expect(view.container.querySelector("img[src='blob:photo']")).toBeNull();
  expect(actions()).not.toContain("consent");
  expect(actions()).not.toContain("prepare");
});

it("counts photos in saved drafts as used", async () => {
  const { client } = mount();
  await waitFor(() => expect(screen.getByRole("button", { name: "a.jpg" }).textContent).toContain("Published"));
  override("usage", { counts: { a: { published: 1, scheduled: 0 } }, drafts: { b: 1 } });
  await client.invalidateQueries();
  const tile = (name: string) => screen.getByRole("button", { name }).closest("[data-asset]")!;
  await waitFor(() => expect(tile("b.jpg").textContent).toContain("In drafts"));
  expect(tile("b.jpg").textContent).not.toContain("Unused");
  fireEvent.change(screen.getByLabelText("Filter all media"), { target: { value: "unused" } });
  await waitFor(() => expect(screen.queryByRole("button", { name: "b.jpg" })).toBeNull());
  await screen.findByRole("button", { name: "c.jpg" });
});

it("says why a series video cannot be created yet", async () => {
  mount();
  override("setup", { video: true, fitting: false, spaces: [], series: [] });
  fireEvent.click(await screen.findByRole("button", { name: /Autumn/ }));
  await waitFor(() => expect(screen.queryByLabelText("Assistant album")).toBeNull());
  fireEvent.click(screen.getAllByRole("button", { name: "Create Post Series" })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Choose photos" }));
  await screen.findByRole("button", { name: /Day 1/ });
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  const [button] = await screen.findAllByRole("button", { name: "Create video" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  const reason = document.querySelector(`[id="${button.getAttribute("aria-describedby")}"]`)!;
  expect(reason.textContent).toBe("Choose 2 to 12 photos to create a video.");
});
