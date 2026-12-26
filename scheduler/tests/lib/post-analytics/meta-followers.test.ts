import { metaFollowerReport, parseFollowerMetrics } from "@/lib/post-analytics/meta-followers";

jest.mock("@/lib/prisma", () => ({
  prisma: { connectedAccount: { findFirst: async () => ({ platform: "instagram", platformAccountId: "123" }) } },
}));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  decryptConnectedAccountSecrets: (account: unknown) => account,
}));
jest.mock("@/lib/oauth/credential-health", () => ({
  refreshConnectedAccountIfNeeded: async () => ({ account: { accessToken: "test" } }),
}));
jest.mock("@/lib/post-analytics/permissions", () => ({
  analyticsAccountReadiness: () => ({ ready: true, missingScopes: [] }),
}));
afterEach(() => {
  jest.restoreAllMocks();
});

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

const report = (period: "custom" | "last_90d" = "custom") =>
  metaFollowerReport("user", null, undefined, {
    accountId: "ig",
    period,
    ...(period === "custom" && { from: "2024-10-15", to: "2024-11-13" }),
  });
it("covers all 30 Pacific days across autumn DST with adjacent bounded requests", async () => {
  const request = jest.spyOn(global, "fetch").mockImplementation(async () =>
    Response.json({
      data: [
        {
          name: "follows_and_unfollows",
          total_value: {
            breakdowns: [
              {
                dimension_keys: ["follow_type"],
                results: [
                  { dimension_values: ["FOLLOWER"], value: 3 },
                  { dimension_values: ["NON_FOLLOWER"], value: 1 },
                ],
              },
            ],
          },
        },
      ],
    }),
  );
  expect(await report()).toMatchObject({ status: "ok", gained: 6, lost: 2, start: "2024-10-15", end: "2024-11-13" });
  const windows = request.mock.calls.map(([url]) => new URL(String(url)).searchParams);
  expect(windows).toHaveLength(2);
  expect(windows[0].get("until")).toEqual(windows[1].get("since"));
  expect(Number(windows[1].get("until")) - Number(windows[0].get("since"))).toEqual(30 * 86_400 + 3600);
  for (const window of windows)
    expect(Number(window.get("until")) - Number(window.get("since"))).toBeLessThanOrEqual(30 * 86_400);
});
it("distinguishes date limits, authorization failures, missing data and provider errors", async () => {
  const request = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(Response.json({ error: { code: 190 } }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ data: [] }));
  expect(await report("last_90d")).toMatchObject({ status: "range" });
  expect(request).not.toHaveBeenCalled();
  for (const status of ["reconnect", "permission", "error", "empty"]) expect(await report()).toMatchObject({ status });
});
