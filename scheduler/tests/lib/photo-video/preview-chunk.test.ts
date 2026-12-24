import { readPreviewChunk } from "@/lib/photo-video/preview-chunk";
const url = "https://files.example.org/photo.jpg";
const read = () => readPreviewChunk(url, 3, 7, (type) => type === "image/jpeg");
function storage(range: string, type = "image/jpeg") {
  return jest
    .spyOn(global, "fetch")
    .mockResolvedValue(new Response("abc", { status: 206, headers: { "content-type": type, "content-range": range } }));
}
afterEach(() => {
  jest.restoreAllMocks();
});
it("reads the requested byte range without forwarding redirects", async () => {
  const fetcher = storage("bytes 3-5/7");
  await expect(read()).resolves.toEqual({ base64: "YWJj", type: "image/jpeg", next: 6 });
  expect(fetcher).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ redirect: "error", headers: { Range: "bytes=3-262146" } }),
  );
});
it.each([
  ["bytes 3-5/8", "image/jpeg"],
  ["bytes 2-4/7", "image/jpeg"],
  ["bytes 3-4/7", "image/jpeg"],
  ["bytes 3-5/7", "text/html"],
])("rejects incorrect ranges or content %s %s", async (range, type) => {
  storage(range, type);
  await expect(read()).rejects.toThrow("Media unavailable");
});
