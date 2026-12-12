import fs from "node:fs";

import { steemArticle, validateSteemContent } from "../src/publishers/steem/validation";
import { downloadToTempFile } from "../src/utils/media";
import { MediaResolver } from "../src/utils/media-resolver";
import { permanentLink } from "../src/utils/permanent-media-link";
import { getDownloadedSourceUrl } from "../src/utils/resolved-media-source";
import { getKeyFromUrl, S3MediaUploader } from "../src/utils/s3";

jest.mock("node:fs");
jest.mock("../src/utils/media", () => ({ downloadToTempFile: jest.fn() }));
jest.mock("../src/utils/s3", () => ({ getKeyFromUrl: jest.fn(), S3MediaUploader: jest.fn() }));

const uploadFile = jest.fn();
const deleteFile = jest.fn();

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(downloadToTempFile).mockResolvedValue("/tmp/source.jpg");
  jest.mocked(fs.statSync).mockReturnValue({ size: 42, mtimeMs: 1 } as fs.Stats);
  jest.mocked(S3MediaUploader).mockImplementation(() => ({ uploadFile, deleteFile }) as never);
  uploadFile.mockResolvedValue("https://storage.example/temp/source.jpg");
});

it("gives URL publishers a managed copy of the exact downloaded file", async () => {
  const resolver = new MediaResolver();
  const result = await resolver.resolve(
    [{ type: "image", url: "https://files.example/mutable-photo" }],
    ["instagram", "threads", "forem"],
  );

  expect(downloadToTempFile).toHaveBeenCalledTimes(1);
  expect(uploadFile).toHaveBeenCalledTimes(1);
  expect(uploadFile).toHaveBeenCalledWith("/tmp/source.jpg", expect.stringContaining("source.jpg"));
  expect(result).toEqual([
    {
      type: "image",
      path: "/tmp/source.jpg",
      url: "https://storage.example/temp/source.jpg",
    },
  ]);
});

it("materializes remote media for path publishers without re-uploading it", async () => {
  const resolver = new MediaResolver();
  const result = await resolver.resolve([{ type: "image", url: "https://files.example/photo.jpg" }], ["x"]);

  expect(result).toEqual([{ type: "image", path: "/tmp/source.jpg", url: "https://files.example/photo.jpg" }]);
  expect(uploadFile).not.toHaveBeenCalled();
});

it("treats local bytes as authoritative when both a path and an external URL are supplied", async () => {
  const resolver = new MediaResolver();
  const result = await resolver.resolve(
    [{ type: "image", path: "/tmp/source.jpg", url: "https://files.example/different.jpg" }],
    ["instagram"],
  );

  expect(downloadToTempFile).not.toHaveBeenCalled();
  expect(uploadFile).toHaveBeenCalledWith("/tmp/source.jpg", expect.stringContaining("source.jpg"));
  expect(result[0]).toMatchObject({
    path: "/tmp/source.jpg",
    url: "https://storage.example/temp/source.jpg",
  });
});

it("preserves provenance through scheduler and publisher spreads for permanent managed videos", async () => {
  jest.mocked(getKeyFromUrl).mockReturnValue("uploads/user/video.mp4");
  const [video] = await new MediaResolver().resolve(
    [{ type: "video", url: "https://storage.example/uploads/user/video.mp4" }],
    ["facebook", "instagram"],
  );
  expect(getDownloadedSourceUrl({ ...video, size: 42 })).toBe(video.url);
  expect(downloadToTempFile).toHaveBeenCalledTimes(1);
  expect(uploadFile).not.toHaveBeenCalled();
  // Deliberately exercise the API's JSON boundary, which drops private symbols.
  // eslint-disable-next-line unicorn/prefer-structured-clone
  expect(getDownloadedSourceUrl(JSON.parse(JSON.stringify(video)))).toBeUndefined();
  expect(getDownloadedSourceUrl({ ...video, path: "/tmp/other.mp4" })).toBeUndefined();
  expect(getDownloadedSourceUrl({ ...video, url: "https://other.example/video.mp4" })).toBeUndefined();
  jest.mocked(fs.statSync).mockReturnValue({ size: 43, mtimeMs: 2 } as fs.Stats);
  expect(getDownloadedSourceUrl(video)).toBeUndefined();
});

it.each([null, "temp_video.mp4"])("uses chunks for external or temporary videos (%s)", async (key) => {
  jest.mocked(getKeyFromUrl).mockReturnValue(key);
  const [video] = await new MediaResolver().resolve(
    [{ type: "video", url: "https://storage.example/video.mp4" }],
    ["facebook"],
  );
  expect(getDownloadedSourceUrl(video)).toBeUndefined();
});

it("does not trust a caller-supplied path plus managed URL as the same video", async () => {
  jest.mocked(getKeyFromUrl).mockReturnValue("uploads/user/video.mp4");
  const [video] = await new MediaResolver().resolve(
    [{ type: "video", path: "/tmp/local.mp4", url: "https://storage.example/uploads/user/video.mp4" }],
    ["facebook"],
  );
  expect(getDownloadedSourceUrl(video)).toBeUndefined();
  expect(downloadToTempFile).not.toHaveBeenCalled();
});

it("keeps the original source for Hive when another target requires temporary hosting", async () => {
  const url = "https://files.example/photo.jpg";
  const [photo, local] = await new MediaResolver().resolve(
    [
      { type: "image", url },
      { type: "image", path: "/tmp/local.jpg" },
    ],
    ["hive", "instagram"],
  );
  expect(photo.url).toBe("https://storage.example/temp/source.jpg");
  expect(permanentLink({ ...photo })).toBe(url);
  expect(permanentLink({ ...local })).toBeUndefined();
});

it("never embeds a temporary managed copy in a permanent Steem article", async () => {
  const url = "https://files.example/photo.jpg";
  const resolver = new MediaResolver();
  const [direct] = await resolver.resolve([{ type: "image", url }], ["steem"]);
  expect(uploadFile).not.toHaveBeenCalled();
  expect(steemArticle({ media: [direct] }).body).toContain(url);
  const [shared] = await resolver.resolve([{ type: "image", url }], ["steem", "instagram"]);
  expect(shared.url).toBe("https://storage.example/temp/source.jpg");
  expect(steemArticle({ media: [{ ...shared }] }).body).toContain(url);
  const [local] = await resolver.resolve([{ type: "image", path: "/tmp/local.jpg" }], ["steem", "instagram"]);
  expect(validateSteemContent({ media: [local] }).isValid).toBe(false);
});
