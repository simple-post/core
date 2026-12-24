import { saveToMedia } from "@/components/media-library/client";

afterEach(() => jest.restoreAllMocks());

it.each([
  ["shot.jpg", "image/jpg", "image/jpeg"],
  ["video.MOV", "", "video/quicktime"],
  ["video.mp4", "VIDEO/MP4; codecs=h264", "video/mp4"],
  ["shot.HEIC", "", "image/heic"],
  ["shot.heif", "application/octet-stream", "image/heif"],
  ["shot.avif", "", "image/avif"],
  ["shot.tif", "", "image/tiff"],
])("uses a single canonical MIME type to reserve and transfer %s", async (name, type, mimeType) => {
  const fetcher = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(Response.json({ url: "https://photo.test/put", uploadId: "ticket" }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ assetId: "file" }));
  const file = new File(["data"], name, { type });
  await saveToMedia(file);
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ action: "prepare", file: { mimeType } });
  expect(fetcher.mock.calls[1]).toEqual([
    "https://photo.test/put",
    expect.objectContaining({ method: "PUT", body: file, headers: { "Content-Type": mimeType } }),
  ]);
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toEqual({ action: "complete", uploadId: "ticket" });
});

it.each([
  ["empty.jpg", "image/jpeg", ""],
  ["deck.pdf", "application/pdf", "%PDF-1.4"],
])("rejects %s before reserving photo storage", async (name, type, content) => {
  const fetcher = jest.spyOn(global, "fetch");
  await expect(saveToMedia(new File([content], name, { type }))).rejects.toThrow(/empty|Unsupported file format/i);
  expect(fetcher).not.toHaveBeenCalled();
});

it("rejects unknown types before starting a reservation", async () => {
  const fetcher = jest.spyOn(global, "fetch");
  await expect(saveToMedia(new File(["data"], "file.xyz"))).rejects.toThrow("Unsupported file format");
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([{ url: null }, { url: "https://photo.test/put", received: true }])(
  "resumes a transferred upload without sending it twice",
  async (ticket) => {
    const fetcher = jest
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(Response.json({ ...ticket, uploadId: "ticket" }))
      .mockResolvedValueOnce(Response.json({ assetId: "done" }));
    const requestKey = crypto.randomUUID();
    const result = await saveToMedia(
      new File(["img"], "frame.jpg", { type: "image/jpeg" }),
      "album",
      "section",
      requestKey,
    );
    expect(result.assetId).toBe("done");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({
      action: "prepare",
      albumId: "album",
      sectionId: "section",
      file: { requestKey },
    });
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({ action: "complete", uploadId: "ticket" });
  },
);
