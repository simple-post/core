import { parseFollowerMetrics } from "@/lib/post-analytics/meta-followers";

jest.mock("@/lib/prisma", () => ({ prisma: {} }));
jest.mock("@/lib/oauth/credential-health", () => ({}));
jest.mock("@/lib/post-analytics/permissions", () => ({}));

it("keeps a reported zero and ignores unknown Instagram breakdowns", () => {
  const raw = {
    data: [
      {
        name: "follows_and_unfollows",
        total_value: {
          breakdowns: [
            {
              dimension_keys: ["follow_type"],
              results: [
                { dimension_values: ["FOLLOWER"], value: 5 },
                { dimension_values: ["NON_FOLLOWER"], value: 0 },
                { dimension_values: ["UNKNOWN"], value: 2 },
              ],
            },
          ],
        },
      },
    ],
  };
  expect(parseFollowerMetrics("instagram", raw, [])).toEqual({ gained: 5, lost: 0 });
  expect(parseFollowerMetrics("instagram", { data: [] }, [])).toEqual({ gained: null, lost: null });
});
it("matches Pacific end dates across DST and never treats missing Facebook days as zero", () => {
  const days = [
    { end_time: "2026-03-08T08:00:00+0000", value: 5 },
    { end_time: "2026-03-09T07:00:00+0000", value: 4 },
  ];
  const raw = {
    data: [
      { name: "page_daily_follows_unique", values: days },
      { name: "page_daily_unfollows_unique", values: [days[1]] },
    ],
  };
  expect(parseFollowerMetrics("facebook", raw, ["2026-03-07", "2026-03-08"])).toEqual({ gained: 9, lost: null });
});
