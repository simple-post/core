import { withoutAnalytics } from "@/lib/post-analytics/platform-support";

it("names connected platforms whose posts are missing from the totals", () => {
  expect(withoutAnalytics(["x", "bluesky", "telegram", "telegram"], undefined)).toContain("telegram");
  expect(withoutAnalytics(["telegram", "telegram"], undefined)).toEqual(["telegram"]);
});

it("includes platforms this account may not use yet", () => {
  const supported = ["instagram", "facebook", "threads", "x"].find(
    (platform) => withoutAnalytics([platform], undefined).length === 0,
  )!;
  expect(withoutAnalytics([supported], [supported])).toEqual([]);
  expect(withoutAnalytics([supported], [])).toEqual([supported]);
});
