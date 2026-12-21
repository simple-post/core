import { webAccountOptions } from "@/lib/scheduling/web-options";
it("strips a restored Facebook time for the UI only, preserving YouTube and the original API payload", () => {
  const publishAt = "2030-01-01T10:00:00Z";
  const options = { fb: { publishAt, placement: "story" }, yt: { publishAt } };
  expect(
    webAccountOptions(options, [
      { id: "fb", platform: "facebook" },
      { id: "yt", platform: "youtube" },
    ]),
  ).toEqual({ fb: { placement: "story" }, yt: { publishAt } });
  expect(webAccountOptions(undefined, [{ id: "fb", platform: "facebook" }])).toEqual({ fb: {} });
  expect(webAccountOptions(undefined, [{ id: "yt", platform: "youtube" }])).toBeUndefined();
  expect(options.fb.publishAt).toBe(publishAt);
});
