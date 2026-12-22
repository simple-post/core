/** @jest-environment jsdom */
import { callTool } from "@/mcp-ui/extensions/host";
import { downloadPreviewAsset } from "@/mcp-ui/extensions/preview-asset";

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
