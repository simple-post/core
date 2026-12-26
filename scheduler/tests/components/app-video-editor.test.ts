/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, useImperativeHandle, type Ref } from "react";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { AppVideoEditor } from "@/app/video-editor/app-video-editor";
import { batchSchema } from "@/lib/media-series/plan";
import type { AppVideoRequest } from "@/lib/photo-video/app-bridge";
import type { MediaFile } from "@/types";

const mockReplace = jest.fn();
const mockStore = jest.fn();
const mockRender = jest.fn();
let mockQuery = "";
const mockRouter = { replace: mockReplace };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(mockQuery),
}));
jest.mock("@simple-post/video-editor", () => ({ VideoPlayer: () => null }), { virtual: true });
jest.mock("@/components/browser-video-editor", () => ({
  BrowserVideoEditor: ({ renderRef, assets }: { renderRef: Ref<typeof mockRender>; assets: object }) => {
    useImperativeHandle(renderRef, () => mockRender, []);
    return Object.keys(assets).length + " photos";
  },
  SimplePostVideoEditor: () => "Series editor",
}));
jest.mock("@/lib/i18n/use-ui-copy", () => ({ useUiCopy: () => ({ copy: (text: string) => text }) }));
jest.mock("@/components/media-upload", () => ({ uploadViaServer: jest.fn() }));
jest.mock("@/components/workspaces/uploads", () => ({
  useComposerUploads: (id: string | null) => (id ? { storeFile: mockStore } : undefined),
}));

const photo = { id: "p1", filename: "one.jpg", size: 12, type: "image", url: "https://cdn.example/1.jpg" } as const;
const photos: MediaFile[] = [photo, { ...photo, id: "p2", url: "https://cdn.example/2.jpg" }];
const mp4: MediaFile = { id: "mp4", filename: "video.mp4", size: 3, type: "video", url: "https://cdn.example/v.mp4" };
const app = window as unknown as {
  webkit?: object;
  SimplePostVideoHost?: object;
  simplepostVideo?: { open: (request: AppVideoRequest) => void };
};
const received = jest.fn();
const messages = () => received.mock.calls.map(([text]) => JSON.parse(text));
const open = (request: AppVideoRequest) => act(async () => app.simplepostVideo!.open(request));

beforeEach(() => {
  mockQuery = "workspace=team";
  app.webkit = { messageHandlers: { simplepostVideo: { postMessage: received } } };
  mockStore.mockResolvedValue(mp4);
  mockRender.mockResolvedValue({ file: new Blob(["mp4"], { type: "video/mp4" }) });
});
afterEach(() => {
  cleanup();
  delete app.webkit;
  delete app.SimplePostVideoHost;
  jest.clearAllMocks();
});

it("opens with the photos of the draft and returns one scheduled video", async () => {
  render(createElement(AppVideoEditor));
  expect(messages()).toEqual([{ type: "ready" }]);
  await open({ kind: "post", media: photos });
  await screen.findByText("2 photos");
  fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
  await waitFor(() => expect(received).toHaveBeenCalledTimes(2));
  expect(mockStore).toHaveBeenCalledWith(expect.objectContaining({ type: "video/mp4" }));
  expect(messages()[1]).toEqual({ type: "post", media: [{ ...mp4, durationSec: 4 }], schedule: true });
});

it("starts empty without photos and reports a closed editor", async () => {
  delete app.webkit;
  app.SimplePostVideoHost = { postMessage: received };
  render(createElement(AppVideoEditor));
  await open({ kind: "post", media: [] });
  await screen.findByText("0 photos");
  expect(screen.getByRole("button", { name: "Schedule" }).hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(messages()[1]).toEqual({ type: "close" }));
});

it("loads series photos from the workspace and returns the edited rows", async () => {
  const original = { fetch: globalThis.fetch, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const load = jest.fn().mockResolvedValue({
    ok: true,
    headers: new Headers({ "Content-Type": "image/jpeg" }),
    blob: async () => new Blob(["photo"]),
  });
  globalThis.fetch = load;
  URL.createObjectURL = () => "blob:photo";
  URL.revokeObjectURL = () => undefined;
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
  try {
    render(createElement(AppVideoEditor));
    await open({ kind: "series", rows: [row], index: 0, items: [{ id: "photo:a", name: "A" }] });
    await screen.findByText("Series editor");
    expect(JSON.parse(load.mock.calls[0][1].body)).toMatchObject({ workspaceId: "team", action: "previewPhoto" });
    fireEvent.click(screen.getByRole("button", { name: "Save video" }));
    await waitFor(() => expect(received).toHaveBeenCalledTimes(2));
    expect(messages()[1]).toMatchObject({
      type: "series",
      rows: [{ assetIds: row.assetIds, cut: { shots: [{}, {}] } }],
    });
  } finally {
    cleanup();
    globalThis.fetch = original.fetch;
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
  }
});

it("sends browsers to the scheduler", () => {
  delete app.webkit;
  render(createElement(AppVideoEditor));
  expect(mockReplace).toHaveBeenCalledWith("/schedule?createVideo=1");
});
