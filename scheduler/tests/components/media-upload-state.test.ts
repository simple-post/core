/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, useState } from "react";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { MediaUpload } from "@/components/media-upload";
import { PostContentEditorFields } from "@/components/post-content-editor-fields";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UiLocaleProvider } from "@/lib/i18n/client";
import type { MediaFile, ThreadSegment } from "@/types";

afterEach(cleanup);

function image(name: string): MediaFile {
  return { id: name, url: "/fixture/" + name, type: "image", contentType: "image/jpeg", filename: name, size: 4 };
}

function mount(storeFile: (file: File) => Promise<MediaFile>, initial: MediaFile[], onChange = jest.fn()) {
  function Form() {
    const [media, setMedia] = useState(initial);
    return createElement(MediaUpload, {
      media,
      onMediaChange: (items: MediaFile[]) => {
        onChange(items);
        setMedia(items);
      },
      storeFile,
    });
  }
  const screenView = render(
    createElement(UiLocaleProvider, {
      locale: "en",
      messages: {},
      children: createElement(TooltipProvider, { children: createElement(Form) }),
    }),
  );
  function select(...names: string[]) {
    const input = screenView.container.querySelector('input[type="file"]')!;
    fireEvent.change(input, {
      target: { files: names.map((name) => new File(["test"], name, { type: "image/jpeg" })) },
    });
  }
  return { select, unmount: screenView.unmount };
}

it("does not restore a removed attachment when another upload finishes", async () => {
  let finish!: (file: MediaFile) => void;
  const storeFile = jest.fn(
    () =>
      new Promise<MediaFile>((resolve) => {
        finish = resolve;
      }),
  );
  const { select } = mount(storeFile, [image("old.jpg")]);
  select("new.jpg");
  await waitFor(() => expect(storeFile).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Remove old.jpg" }));
  expect(screen.queryByAltText("old.jpg")).toBeNull();
  await act(async () => finish(image("new.jpg")));
  expect(screen.getByAltText("new.jpg")).toBeTruthy();
  expect(screen.queryByAltText("old.jpg")).toBeNull();
});

it("retains duplicate filenames with distinct upload identities", async () => {
  let id = 0;
  const storeFile = jest.fn(async (file: File) => ({ ...image(file.name), id: String(++id) }));
  const { select } = mount(storeFile, []);
  select("qa.jpg", "qa.jpg");
  await waitFor(() => expect(screen.getAllByAltText("qa.jpg")).toHaveLength(2));
  expect(storeFile).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getAllByRole("button", { name: "Remove qa.jpg" })[0]);
  expect(screen.getAllByAltText("qa.jpg")).toHaveLength(1);
});

it("does not attach a late upload to a closed editor", async () => {
  let finish!: (file: MediaFile) => void;
  const storeFile = jest.fn(
    () =>
      new Promise<MediaFile>((resolve) => {
        finish = resolve;
      }),
  );
  const onChange = jest.fn();
  const { select, unmount } = mount(storeFile, [], onChange);
  select("late.jpg");
  await waitFor(() => expect(storeFile).toHaveBeenCalledTimes(1));
  unmount();
  await act(async () => finish(image("late.jpg")));
  expect(onChange).not.toHaveBeenCalled();
});

it.each([0, 1])("keeps an in-flight upload with its own reply when removing reply %i", async (removed) => {
  let finish!: (file: MediaFile) => void;
  const storeFile = jest.fn(
    () =>
      new Promise<MediaFile>((resolve) => {
        finish = resolve;
      }),
  );
  function ThreadForm() {
    const [segments, setSegments] = useState<ThreadSegment[]>([
      { message: "first" },
      { message: "second" },
      { message: "last" },
    ]);
    return createElement(PostContentEditorFields, {
      id: "thread",
      message: "opening",
      media: [],
      onMediaChange: jest.fn(),
      onMessageChange: jest.fn(),
      uploadProps: { storeFile },
      thread: {
        segments,
        onAdd: jest.fn(),
        onMessageChange: jest.fn(),
        onRemove: (index) => setSegments((rows) => rows.filter((_, i) => i !== index)),
        onMediaChange: (index, media) =>
          setSegments((rows) => rows.map((row, i) => (i === index ? { ...row, media } : row))),
      },
    });
  }
  const { container } = render(
    createElement(UiLocaleProvider, {
      locale: "en",
      messages: {},
      children: createElement(TooltipProvider, { children: createElement(ThreadForm) }),
    }),
  );
  // The root message and the first reply precede the second reply.
  fireEvent.change(container.querySelectorAll('input[type="file"]')[2], {
    target: { files: [new File(["test"], "second.jpg", { type: "image/jpeg" })] },
  });
  await waitFor(() => expect(storeFile).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Remove post " + (removed + 2) }));
  await act(async () => finish(image("second.jpg")));
  if (removed === 1) expect(screen.queryByAltText("second.jpg")).toBeNull();
  else expect(screen.getByDisplayValue("second").parentElement?.contains(screen.getByAltText("second.jpg"))).toBe(true);
});
