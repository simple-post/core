/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, useImperativeHandle, type Ref } from "react";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ComposerVideo } from "@/components/create-video";
import type { MediaFile } from "@/types";

const renderVideo = jest.fn();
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
    expect.objectContaining({ shots: expect.arrayContaining([expect.objectContaining({ assetId: "photo-0" })]) }),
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
