import { buildCohortReport, type CohortAccount } from "@/lib/analytics/cohort-report";
const date = (day: number) => new Date(Date.UTC(2026, 9, day));
function user(extra: Partial<CohortAccount> = {}): CohortAccount {
  return {
    createdAt: date(1),
    acquisition: { source: "direct", measurementVersion: "funnel-v2", signupVersion: "otp", onboardingVersion: "v2" },
    activationMilestone: { socialConnectedAt: date(2), firstPostPublishedAt: date(4) },
    freeTrial: { startsAt: date(1), expiresAt: date(8) },
    firstPayment: null,
    ...extra,
  };
}
it("uses equal per-person observation windows and excludes immature users", () => {
  const report = buildCohortReport(
    [
      user({ firstPayment: { paidAt: date(16) } }),
      user({ createdAt: date(27), activationMilestone: { socialConnectedAt: date(28) } }),
    ],
    { now: date(29), windowDays: 7 },
  );
  const rows = report.rows;
  expect(rows.reduce((n, r) => n + r.eligible, 0)).toBe(1);
  expect(rows.reduce((n, r) => n + r.immature, 0)).toBe(1);
  expect(rows[0]).toMatchObject({ eligible: 1, paid: 0, published: 1, socialConnected: 1 });
});
it("waits for actual 30-day expiry plus payment grace and classifies loss at expiry", () => {
  const report = buildCohortReport(
    [
      user({ createdAt: date(1), freeTrial: { startsAt: date(1), expiresAt: date(31) } }),
      user({ activationMilestone: { socialConnectedAt: date(3), firstPostPublishedAt: date(10) } }),
    ],
    { now: date(29), windowDays: 7, trialGraceDays: 7, groupBy: "trial_days" },
  );
  expect(report.rows.find((r) => r.dimensions.trialDays === "30")).toMatchObject({ expiredTrialEligible: 0 });
  expect(report.rows.find((r) => r.dimensions.trialDays === "7")).toMatchObject({
    expiredTrialEligible: 1,
    expiredUnpaidSocialNoPublish: 1,
    expiredUnpaidPublished: 0,
  });
});
it("never replaces direct first touch with an inferred assistant source", () => {
  const account = user({
    acquisition: {
      source: "direct",
      signupEntryPoint: "assistant_authorize",
      lastNonDirect: { source: "chatgpt.com", landingPage: "/" },
    },
  });
  expect(buildCohortReport([account], { now: date(29) }).rows[0].dimensions).toMatchObject({
    source: "direct",
    entrypoint: "assistant_authorize",
  });
  expect(
    buildCohortReport([account], { now: date(29), attribution: "last_non_direct" }).rows[0].dimensions,
  ).toMatchObject({ source: "chatgpt" });
});
it("reports totals and does not count new stages in historical cohorts", () => {
  const report = buildCohortReport(
    [
      user({ acquisition: { source: "direct" }, activationMilestone: { firstToolCalledAt: date(2) } }),
      user({ activationMilestone: { firstToolCalledAt: date(2) } }),
    ],
    { now: date(29) },
  );
  expect(report.rows).toHaveLength(1);
  expect(report.totals).toMatchObject({ signups: 2, eligible: 2, newStageEligible: 1, toolCalled: 1 });
});
it("does not count events before signup or after the fixed deadline", () => {
  const report = buildCohortReport(
    [
      user({
        activationMilestone: { aiConnectedAt: date(0), socialConnectedAt: date(10), firstPostPublishedAt: date(29) },
      }),
    ],
    { now: date(29), windowDays: 7 },
  );
  expect(report.rows[0]).toMatchObject({ eligible: 1, aiConnected: 0, socialConnected: 0, published: 0 });
});

it("separates authorization referrers from marketing discovery", () => {
  const report = buildCohortReport(
    [
      user({
        acquisition: {
          source: "chatgpt.com",
          sourceMethod: "referrer",
          landingPage: "/app",
          signupEntryPoint: "assistant_authorize",
        },
      }),
      user({
        acquisition: {
          source: "chatgpt.com",
          sourceMethod: "referrer",
          landingPage: "/",
          signupEntryPoint: "assistant_authorize",
        },
      }),
    ],
    { now: date(29) },
  );
  expect(report.rows.map((row) => row.dimensions.source).sort()).toEqual(["chatgpt", "chatgpt (authorization)"]);
  expect(report.totals.signups).toBe(2);
});

it("uses the preceding step as the ordered funnel denominator and ages payment separately", () => {
  const stages = { socialConnectedAt: date(2), firstPostCreatedAt: date(3), firstPostPublishedAt: date(4) };
  const report = buildCohortReport(
    [
      user({ activationMilestone: stages, firstPayment: { paidAt: date(11) } }),
      user({ activationMilestone: { ...stages, firstPostCreatedAt: date(1) }, firstPayment: { paidAt: date(11) } }),
      user({
        createdAt: date(22),
        activationMilestone: {
          socialConnectedAt: date(23),
          firstPostCreatedAt: date(24),
          firstPostPublishedAt: date(25),
        },
      }),
    ],
    { now: date(32) },
  );
  expect(report.orderedFunnel.totals).toMatchObject({
    eligible7d: 3,
    eligible30d: 2,
    connected: { users: 3, previous: 3 },
    saved: { users: 2, previous: 3 },
    published: { users: 2, previous: 2 },
    paid: { users: 1, previous: 1 },
  });
});
it("re-cuts signups by week, source and campaign so an ad spike stays separate", () => {
  const ad = { source: "chatgpt", campaign: "ads-oct", measurementVersion: "funnel-v2" };
  const report = buildCohortReport(
    [user({ acquisition: ad }), user({ acquisition: ad }), user({ createdAt: date(8) })],
    { now: date(29), groupBy: "signup_week_source" },
  );
  expect(report.rows.map((row) => [row.dimensions, row.signups])).toEqual(
    expect.arrayContaining([
      [{ signupWeek: "2026-09-28", source: "chatgpt", campaign: "ads-oct" }, 2],
      [{ signupWeek: "2026-10-05", source: "direct", campaign: "—" }, 1],
    ]),
  );
});
it("groups the funnel by the optional signup answer and keeps missing answers apart from skips", () => {
  const report = buildCohortReport(
    [
      user({ signupSource: "ai_assistant" }),
      user({ signupSource: "skipped" }),
      user({ signupSource: null }),
      user({ signupSource: "not an option" }),
      user(),
    ],
    { now: date(29), groupBy: "signup_answer" },
  );
  const signups = Object.fromEntries(report.rows.map((row) => [row.dimensions.signupAnswer, row.signups]));
  expect(signups).toEqual({ ai_assistant: 1, skipped: 1, unanswered: 3 });
  expect(report.rows.find((row) => row.dimensions.signupAnswer === "ai_assistant")).toMatchObject({
    socialConnected: 1,
    published: 1,
  });
});
