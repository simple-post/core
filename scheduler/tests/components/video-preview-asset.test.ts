/** @jest-environment jsdom */
import { depthPreview } from "@/components/video-depth-preview";
import { callTool } from "@/mcp-ui/extensions/host";
import { downloadPreviewAsset, draftTextures, storeDraftVideo } from "@/mcp-ui/extensions/preview-asset";

import type { App } from "@modelcontextprotocol/ext-apps";

jest.mock("@/mcp-ui/extensions/host", () => ({ callTool: jest.fn() }));
const call = jest.mocked(callTool);
const app = {} as App;
const url = "https://files.example.org/photo.jpg";

it("reassembles draft photo chunks as a data URL for restricted frames", async () => {
  call
    .mockResolvedValueOnce({ type: "image/jpeg", base64: "YWJj", next: 3 })
    .mockResolvedValueOnce({ type: "image/jpeg", base64: "ZA==", next: null });
  const result = await downloadPreviewAsset(app, { sessionId: "draft" }, { url }, new AbortController().signal);
  expect(call).toHaveBeenNthCalledWith(
    1,
    app,
    "read_post_video_photo",
    { sessionId: "draft", url, offset: 0 },
    "_meta",
  );
  expect(call).toHaveBeenNthCalledWith(
    2,
    app,
    "read_post_video_photo",
    { sessionId: "draft", url, offset: 3 },
    "_meta",
  );
  expect(result.url).toBe("data:image/jpeg;base64,YWJjZA==");
});

it("keeps the separate project reader and rejects non-contiguous preview chunks", async () => {
  call.mockResolvedValueOnce({ type: "image/jpeg", base64: "YWJj", next: 4 });
  await expect(
    downloadPreviewAsset(app, { videoId: "project", assetId: "shot" }, { url }, new AbortController().signal),
  ).rejects.toThrow("Could not load preview media");
  expect(call).toHaveBeenLastCalledWith(
    app,
    "read_photo_video_asset",
    { videoId: "project", assetId: "shot", offset: 0 },
    "_meta",
  );
});

it("shares the existing editor read across photos and caches depth without new tools or credentials", async () => {
  const savedFetch = globalThis.fetch;
  const request = jest.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(["abc"], { type: "image/png" }) });
  globalThis.fetch = request;
  const meta = {
    draftVideoPhotos: [
      { url, photo: "/a", depth: "/d", layers: "/l" },
      { url: url + "2", photo: "/b" },
    ],
  };
  call.mockClear().mockResolvedValue(meta);
  try {
    const load = draftTextures(app, "draft");
    const signal = new AbortController().signal;
    expect(await Promise.all([load(url, "photo", signal), load(url + "2", "photo", signal)])).toEqual([
      "data:image/png;base64,YWJj",
      "data:image/png;base64,YWJj",
    ]);
    expect(await load(url, "depth", signal)).toBe("data:image/png;base64,YWJj");
    await load(url, "depth", signal);
    await load(url, "layers", signal);
    await load(url, "layers", signal);
    expect(await load(url + "missing", "photo", signal)).toBeUndefined();
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(app, "read_post_editor_session", { sessionId: "draft" }, "_meta");
    expect(request.mock.calls.map(([link]) => link)).toEqual(["/a", "/b", "/d", "/l"]);
    expect(request).toHaveBeenCalledWith("/a", { credentials: "omit", redirect: "error", signal });
  } finally {
    globalThis.fetch = savedFetch;
  }
});

it("plays rendered cuts from the managed file without touching the saved draft", async () => {
  const savedFetch = globalThis.fetch;
  const url = "https://files.example.org/export.mp4";
  const request = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ url }) });
  globalThis.fetch = request;
  const file = new Blob(["mp4"], { type: "video/mp4" });
  const controller = new AbortController();
  try {
    const prepare = jest.fn().mockResolvedValue("/upload");
    await expect(storeDraftVideo(app, "draft", prepare, file, controller.signal)).resolves.toBe(url);
    expect(request).toHaveBeenCalledWith("/upload", {
      method: "POST",
      body: file,
      signal: controller.signal,
      headers: { "Content-Type": "video/mp4" },
      credentials: "omit",
      redirect: "error",
    });
    controller.abort();
    await expect(storeDraftVideo(app, "draft", prepare, file, controller.signal)).rejects.toHaveProperty(
      "name",
      "AbortError",
    );
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

it("keeps LaMa and ordinary depth separate for the same workspace photo", async () => {
  const savedFetch = globalThis.fetch;
  const savedUrl = URL.createObjectURL;
  const request = jest
    .fn()
    .mockImplementation(async () => ({ ok: true, status: 200, blob: async () => new Blob(["image"]) }));
  globalThis.fetch = request;
  URL.createObjectURL = jest.fn().mockReturnValueOnce("blob:regular").mockReturnValueOnce("blob:layers");
  const old = location.href;
  try {
    history.replaceState(null, "", "/?workspace=mine");
    const load = depthPreview(() => "/photo", new Map(), ((s: string) => s) as Parameters<typeof depthPreview>[2]);
    const signal = new AbortController().signal;
    expect(await load("one", signal, jest.fn())).toBe("blob:regular");
    expect(await load("one", signal, jest.fn(), true)).toBe("blob:layers");
    expect(await load("one", signal, jest.fn(), false)).toBe("blob:regular");
    expect(await load("one", signal, jest.fn(), true)).toBe("blob:layers");
    expect(request.mock.calls.map(([url]) => String(url))).toEqual([
      "/photo",
      location.origin + "/api/v1/video/depth?workspace=mine",
      "/photo",
      location.origin + "/api/v1/video/depth?workspace=mine&lama=1",
    ]);
  } finally {
    globalThis.fetch = savedFetch;
    URL.createObjectURL = savedUrl;
    history.replaceState(null, "", old);
  }
});
