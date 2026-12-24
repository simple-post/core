/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import SeriesVideo from "@/components/media-library/series-video";
import { VideoProgress } from "@/components/media-library/video-progress";
import { batchSchema } from "@/lib/media-series/plan";

jest.mock("@/components/browser-video-editor", () => ({
  SimplePostVideoEditor: ({ assets }: { assets: Record<string, { url: string }> }) =>
    `${assets["photo-1"].url} / ${assets["photo-2"].url}`,
}));
const row = batchSchema.parse({
  assetIds: ["photo:a", "photo:b"],
  format: "video",
  motion: "still",
  caption: "",
  crop: "original",
  accountId: "account",
  privacy: "private",
  at: "2027-01-01T10:00:00.000Z",
});
const editor = () =>
  createElement(SeriesVideo, {
    rows: [{ ...row, assetIds: [...row.assetIds] }],
    index: 0,
    items: [],
    save: jest.fn(),
    close: jest.fn(),
  });
const originalFetch = globalThis.fetch;
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
const photo = (name: string) => ({
  ok: true,
  headers: new Headers({ "Content-Type": "image/jpeg" }),
  blob: async () => new Blob([name]),
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
});
it("counts prepared photos, keeps shot order and releases the private URLs on close", async () => {
  let finish!: (value: ReturnType<typeof photo>) => void;
  const first = new Promise<ReturnType<typeof photo>>((resolve) => {
    finish = resolve;
  });
  globalThis.fetch = jest.fn().mockReturnValueOnce(first).mockResolvedValueOnce(photo("b"));
  URL.createObjectURL = jest.fn().mockReturnValueOnce("blob:b").mockReturnValueOnce("blob:a");
  URL.revokeObjectURL = jest.fn();
  const view = render(editor());
  await screen.findByText("1 of 2");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("1");
  expect(screen.getByRole("button", { name: "Save video" }).hasAttribute("disabled")).toBe(true);
  finish(photo("a"));
  await screen.findByText("blob:a / blob:b");
  view.rerender(editor());
  expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:a");
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:b");
});
it("recovers from a rejected photo without passing an error response to the editor", async () => {
  globalThis.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false, json: async () => ({ error: "Photo unavailable" }) })
    .mockResolvedValue(photo("b"));
  URL.createObjectURL = jest.fn().mockReturnValue("blob:ok");
  URL.revokeObjectURL = jest.fn();
  render(editor());
  await screen.findByText("Photo unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Retry preview" }));
  await screen.findByText("blob:ok / blob:ok");
});
it("aborts pending preview requests on close", async () => {
  const fetcher = jest.fn((_url: string, _init: RequestInit) => new Promise<Response>(() => {}));
  globalThis.fetch = fetcher as typeof fetch;
  const view = render(editor());
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  view.unmount();
  for (const [, init] of fetcher.mock.calls) expect(init.signal?.aborted).toBe(true);
});
it("uses indeterminate progress whenever the worker only knows the stage", () => {
  const view = render(createElement(VideoProgress, { stage: "queued" }));
  expect(screen.getByRole("status").textContent).toContain("Waiting");
  view.rerender(createElement(VideoProgress, { stage: "rendering" }));
  expect(screen.getByRole("status").textContent).toContain("Rendering video");
  expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);
});
