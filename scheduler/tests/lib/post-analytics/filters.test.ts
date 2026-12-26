import { bestSlot, observedFollowerChanges, publicationType } from "@/lib/post-analytics/filters";
import { analyticsPostsQuerySchema, analyticsSummaryQuerySchema } from "@/lib/post-analytics/schemas";

it("ranks pairs by measured engagement, then evidence, without relying on single outliers", () => {
  const a = { weekday: 2, hour: 3, posts: 1, averageEngagements: 99 };
  expect(bestSlot([a, { ...a, posts: 5, averageEngagements: null }])).toBeNull();
  const b = { ...a, hour: 9, posts: 2, averageEngagements: 5 };
  const c = { ...b, hour: 14, posts: 5 };
  expect(bestSlot([a, b, c])).toEqual(c);
});
it("keeps gains and losses separate, including changes from the baseline but never counting the first total", () => {
  const series = [12, 10, 15, 14].map((followers) => ({ followers }));
  expect(observedFollowerChanges(series, 8)).toEqual({ increases: 9, decreases: 3 });
  expect(observedFollowerChanges(series)).toEqual({ increases: 5, decreases: 3 });
  expect(observedFollowerChanges(series.slice(0, 1))).toBeNull();
  expect(observedFollowerChanges([], 5)).toBeNull();
  expect(observedFollowerChanges([{ followers: 0 }], 0)).toEqual({ increases: 0, decreases: 0 });
});
it("uses the delivered variant, including empty overrides and non-thread platforms", () => {
  const post = {
    media: [{ type: "image" }],
    thread: [{ message: "reply" }],
    accountOverrides: { a: { media: [], thread: [] }, b: { media: [{ type: "video" }] } },
    importedNativeId: null,
  };
  expect(publicationType(post, "a", "x")).toBe("text");
  expect(publicationType(post, "b", "instagram")).toBe("video");
  expect(publicationType(post, "b", "bluesky")).toBe("thread");
  expect(publicationType({ ...post, media: [{ type: "image" }, { type: "video" }] }, "c", "facebook")).toBe("carousel");
});

it("requires a metric when an explicit threshold is supplied", () => {
  for (const schema of [analyticsPostsQuerySchema, analyticsSummaryQuerySchema]) {
    expect(schema.safeParse({ minimum: "0" }).success).toBe(false);
    expect(schema.parse({ metric: "likes", minimum: "0" })).toMatchObject({ metric: "likes", minimum: 0 });
    expect(schema.safeParse({ postType: "document" }).success).toBe(false);
  }
});
