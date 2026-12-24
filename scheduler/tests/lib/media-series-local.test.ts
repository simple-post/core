import { downloadToTempFile } from "@simple-post/sdk";

import { localSeriesStorage } from "@/lib/media-series/local-storage";
import { localReviewUser } from "@/lib/middleware/origin";

const file = "1234-00000000-0000-0000-0000-000000000000.jpg";
const base = "http://127.0.0.1:3218";
const url = base + "/uploads/test/" + file;
const headers = new Headers({ host: "localhost:3000", origin: "http://localhost:3000" });

beforeEach(() => {
  jest.replaceProperty(process, "env", {
    ...process.env,
    NODE_ENV: "development",
    LOCAL_SERIES_USER: "test",
    LOCAL_SERIES_DIR: "/tmp/series",
    LOCAL_PREVIEW_ENDPOINT: "http://127.0.0.1:3217",
    S3_STORAGE_BASE_URL: base,
  });
});
afterEach(() => jest.restoreAllMocks());

test("only the local test user may inspect their own generated files", async () => {
  const store = localSeriesStorage("test")!;
  expect(store.resolve(url)).toBe("/tmp/series/" + file);
  for (const other of [
    url + "?key=1",
    url.replace("test/", "other/"),
    url.replace("test/", "test/../"),
    url.replace("3218", "3219"),
  ])
    expect(store.resolve(other)).toBeUndefined();
  expect(localSeriesStorage("other")).toBeUndefined();
  await expect(store.withSource(url, async () => 1)).rejects.toThrow("missing");
  await expect(downloadToTempFile(url)).rejects.toThrow(/localhost|private/i);
});

test("local review is restricted to matched loopback origin, host and session", () => {
  expect(localReviewUser(headers)).toBe("test");
  expect(localReviewUser(new Headers({ host: "example.org", origin: "http://localhost:3000" }))).toBeUndefined();
  expect(localReviewUser(new Headers({ host: "localhost:3000", origin: "https://other.example" }))).toBeUndefined();
  Object.assign(process.env, { NODE_ENV: "production" });
  expect(localReviewUser(headers)).toBeUndefined();
  expect(localSeriesStorage("test")).toBeUndefined();
});
