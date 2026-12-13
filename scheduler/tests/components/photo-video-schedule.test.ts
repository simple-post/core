/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, useImperativeHandle, type Ref } from "react";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ComposerVideo } from "@/components/create-video";
import { PhotoVideoComposerImport } from "@/components/photo-video-composer-import";
import type { MediaFile } from "@/types";

const renderVideo = jest.fn();
const mockReplace = jest.fn();
const mockSetMedia = jest.fn();
const mockSetPostingMode = jest.fn();
const mockDraft = {
  isHydrated: true,
  media: [] as MediaFile[],
  setMedia: mockSetMedia,
  setPostingMode: mockSetPostingMode,
};
jest.mock("next/navigation", () => ({ useRouter: () => ({ replace: mockReplace }) }));
jest.mock("@/hooks/use-billing", () => ({ useBillingStatus: () => ({ data: { active: true } }) }));
jest.mock("@/components/post-draft-context", () => ({ usePostDraft: () => mockDraft }));
jest.mock("@simple-post/video-editor", () => ({ VideoPlayer: () => null }), { virtual: true });
jest.mock("@/components/browser-video-editor", () => ({
  BrowserVideoEditor: ({ renderRef }: { renderRef: Ref<typeof renderVideo> }) => {
    useImperativeHandle(renderRef, () => renderVideo, []);
    return null;
  },
}));
jest.mock("@/lib/i18n/use-ui-copy", () => ({ useUiCopy: () => ({ copy: (text: string) => text }) }));
jest.mock("@/components/media-upload", () => ({ uploadViaServer: jest.fn() }));

const photo = {
  id: "p1",
  filename: "one.jpg",
  size: 12,
  type: "image",
  url: "https://cdn.example/one.jpg",
} satisfies MediaFile;
const photos = [photo, { ...photo, id: "p2", url: "https://cdn.example/two.jpg" }];
const mp4 = {
  id: "mp4",
  filename: "video.mp4",
  size: 3,
  type: "video",
  url: "https://cdn.example/video.mp4",
} satisfies MediaFile;

beforeEach(() => {
  renderVideo.mockReset();
  renderVideo.mockResolvedValue({ file: new Blob(["mp4"], { type: "video/mp4" }) });
});

it("renders and attaches the cut before opening the composer schedule controls", async () => {
  const change = jest.fn();
  const schedule = jest.fn();
  const upload = jest.fn().mockResolvedValue(mp4);
  render(
    createElement(ComposerVideo, {
      media: photos,
      onMediaChange: change,
      onScheduleVideo: schedule,
      storeFile: upload,
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Create video" }));
  fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
  await waitFor(() => expect(schedule).toHaveBeenCalledTimes(1));
  expect(renderVideo).toHaveBeenCalledWith(
    expect.objectContaining({
      shots: expect.arrayContaining([expect.objectContaining({ assetId: "photo-0", direction: "right" })]),
    }),
    "export",
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(upload).toHaveBeenCalledWith(expect.objectContaining({ type: "video/mp4" }));
  expect(change).toHaveBeenCalledWith([{ ...mp4, durationSec: 4 }]);
  expect(change.mock.invocationCallOrder[0]).toBeLessThan(schedule.mock.invocationCallOrder[0]);
});

it("keeps the photo draft in place when rendering fails", async () => {
  renderVideo.mockRejectedValue(new Error("Encoding failed"));
  const change = jest.fn();
  const schedule = jest.fn();
  const upload = jest.fn();
  render(
    createElement(ComposerVideo, {
      media: photos,
      onMediaChange: change,
      onScheduleVideo: schedule,
      storeFile: upload,
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Create video" }));
  fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Encoding failed");
  expect(upload).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
  expect(schedule).not.toHaveBeenCalled();
});

it("shows render progress in a modal and keeps the editor open after canceling", async () => {
  renderVideo.mockImplementation((_cut, _profile, signal, progress) => {
    progress("Rendering shot 1 of 2");
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const storeFile = jest.fn();
  render(
    createElement(ComposerVideo, {
      media: photos,
      onMediaChange: jest.fn(),
      onScheduleVideo: jest.fn(),
      storeFile,
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Create video" }));
  fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
  expect(screen.getByRole("dialog", { name: "Saving video…" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Rendering shot 1 of 2");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await screen.findByRole("dialog", { name: "Photo video" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(storeFile).not.toHaveBeenCalled();
});

it("opens the standalone editor without treating existing draft media as the new video", () => {
  const close = jest.fn();
  const change = jest.fn();
  render(
    createElement(ComposerVideo, {
      media: photos,
      onMediaChange: change,
      onScheduleVideo: jest.fn(),
      onCloseStandalone: close,
    }),
  );
  expect(screen.getByRole("dialog", { name: "Photo video" })).toBeTruthy();
  const schedule = screen.getByRole<HTMLButtonElement>("button", { name: "Replace attachments and open composer" });
  expect(schedule.disabled).toBe(true);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
  expect(change).not.toHaveBeenCalled();
});

describe("opening the composer from the ChatGPT editor", () => {
  const priorFetch = globalThis.fetch;

  beforeEach(() => {
    mockDraft.media = [];
    mockReplace.mockClear();
    mockSetMedia.mockClear();
    mockSetPostingMode.mockClear();
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ media: mp4 }) });
  });

  afterEach(() => {
    globalThis.fetch = priorFetch;
  });

  it("attaches the rendered revision and opens scheduling automatically", async () => {
    render(createElement(PhotoVideoComposerImport, { id: "trip", revision: "5" }));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/schedule"));
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/v1/video/projects/trip?revision=5", expect.any(Object));
    expect(mockSetMedia).toHaveBeenCalledWith([mp4]);
    expect(mockSetPostingMode).toHaveBeenCalledWith("schedule");
    expect(mockSetMedia.mock.invocationCallOrder[0]).toBeLessThan(mockReplace.mock.invocationCallOrder[0]);
  });

  it("preserves existing attachments until the user chooses to replace them", async () => {
    mockDraft.media = photos;
    render(createElement(PhotoVideoComposerImport, { id: "trip", revision: "5" }));

    const replace = await screen.findByRole("button", { name: "Replace attachments and open composer" });
    expect(mockSetMedia).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();

    fireEvent.click(replace);
    expect(mockSetMedia).toHaveBeenCalledWith([mp4]);
    expect(mockSetPostingMode).toHaveBeenCalledWith("schedule");
    expect(mockReplace).toHaveBeenCalledWith("/schedule");
  });
});
