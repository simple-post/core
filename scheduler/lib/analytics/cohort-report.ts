import { acquisitionLabels } from "./report";
import { isSignupSourceAnswer } from "./signup-source";

const DAY = 86_400_000;
export const COHORT_GROUPS = [
  "source",
  "campaign",
  "entrypoint",
  "landing_page",
  "trial_days",
  "signup_week",
  "preview_tool",
  "signup_week_source",
  "signup_answer",
] as const;
export type CohortGroup = (typeof COHORT_GROUPS)[number];
type Milestones = {
  aiConnectedAt?: Date | null;
  socialConnectedAt?: Date | null;
  firstPostCreatedAt?: Date | null;
  firstPostScheduledAt?: Date | null;
  firstPostPublishedAt?: Date | null;
  firstToolCalledAt?: Date | null;
  firstToolSucceededAt?: Date | null;
  firstPostAttemptedAt?: Date | null;
  secondPublishingDayAt?: Date | null;
};
export interface CohortAccount {
  createdAt: Date;
  acquisition: unknown;
  /** Answer to the optional signup question; null when not answered. */
  signupSource?: string | null;
  activationMilestone: Milestones | null;
  freeTrial: { startsAt: Date; expiresAt: Date } | null;
  firstPayment: { paidAt: Date } | null;
}
function metadata(value: unknown): Record<string, unknown> {
  try {
    if (typeof value === "string") value = JSON.parse(value);
  } catch {
    return {};
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
const stages = {
  aiConnected: "aiConnectedAt",
  socialConnected: "socialConnectedAt",
  postCreated: "firstPostCreatedAt",
  postScheduled: "firstPostScheduledAt",
  published: "firstPostPublishedAt",
} as const;
const newStages = {
  toolCalled: "firstToolCalledAt",
  toolSucceeded: "firstToolSucceededAt",
  postAttempted: "firstPostAttemptedAt",
  repeatPublished: "secondPublishingDayAt",
} as const;
function counters() {
  return {
    signups: 0,
    eligible: 0,
    immature: 0,
    newStageEligible: 0,
    noTrial: 0,
    aiConnected: 0,
    socialConnected: 0,
    toolCalled: 0,
    toolSucceeded: 0,
    postAttempted: 0,
    postCreated: 0,
    postScheduled: 0,
    published: 0,
    repeatPublished: 0,
    paid: 0,
    expiredTrialEligible: 0,
    trialPaid: 0,
    expiredUnpaidNoSocial: 0,
    expiredUnpaidSocialNoPublish: 0,
    expiredUnpaidPublished: 0,
  };
}
function orderedCounters() {
  return {
    signups: 0,
    knownSource: 0,
    eligible7d: 0,
    eligible30d: 0,
    connected7d: 0,
    saved7d: 0,
    published7d: 0,
    published7dEligible30d: 0,
    paid30d: 0,
    allPaid30d: 0,
  };
}

function withDenominators(counts: ReturnType<typeof orderedCounters>) {
  return {
    ...counts,
    connected: { users: counts.connected7d, previous: counts.eligible7d },
    saved: { users: counts.saved7d, previous: counts.connected7d },
    published: { users: counts.published7d, previous: counts.saved7d },
    paid: { users: counts.paid30d, previous: counts.published7dEligible30d },
    signupToPaid: { users: counts.allPaid30d, previous: counts.eligible30d },
  };
}

export function buildCohortReport(
  accounts: readonly CohortAccount[],
  options: {
    now?: Date;
    windowDays?: 1 | 7 | 14 | 30;
    trialGraceDays?: 0 | 7 | 14;
    attribution?: "first" | "last_non_direct";
    groupBy?: CohortGroup;
  } = {},
) {
  const now = options.now ?? new Date(),
    windowDays = options.windowDays ?? 7,
    grace = options.trialGraceDays ?? 7,
    groupBy = options.groupBy ?? "source";
  const totals = counters(),
    rows = new Map<string, ReturnType<typeof counters> & { dimensions: Record<string, string> }>();
  const orderedTotals = orderedCounters();
  const orderedWeeks = new Map<string, ReturnType<typeof orderedCounters>>();
  const quality = {
    signups: 0,
    unknownSource: 0,
    directSource: 0,
    taggedCampaign: 0,
    versioned: 0,
    missingMilestones: 0,
  };
  for (const account of accounts) {
    if (account.createdAt > now) continue;
    const data = metadata(account.acquisition),
      first = acquisitionLabels(account.acquisition),
      source = acquisitionLabels(account.acquisition, options.attribution ?? "first");
    const entrypoint = typeof data.signupEntryPoint === "string" ? data.signupEntryPoint : "unknown";
    const versioned = data.measurementVersion === "funnel-v2";
    const selectedTouch =
      options.attribution === "last_non_direct" && data.lastNonDirect ? metadata(data.lastNonDirect) : data;
    const sourceLabel =
      entrypoint === "assistant_authorize" && source.landingPage === "/app" && selectedTouch.sourceMethod === "referrer"
        ? `${source.source} (authorization)`
        : source.source;
    const duration = account.freeTrial
      ? String(
          Math.round(((account.freeTrial.expiresAt.getTime() - account.freeTrial.startsAt.getTime()) / DAY) * 10) / 10,
        )
      : "none";
    const week = new Date(account.createdAt);
    week.setUTCHours(0, 0, 0, 0);
    week.setUTCDate(week.getUTCDate() - ((week.getUTCDay() + 6) % 7));
    const signupWeek = week.toISOString().slice(0, 10);
    const ordered = orderedWeeks.get(signupWeek) ?? orderedCounters();
    orderedWeeks.set(signupWeek, ordered);
    const countOrdered = (key: keyof typeof ordered) => {
      ordered[key]++;
      orderedTotals[key]++;
    };
    countOrdered("signups");
    if (first.source !== "unknown") countOrdered("knownSource");
    const day7 = account.createdAt.getTime() + 7 * DAY;
    const day30 = account.createdAt.getTime() + 30 * DAY;
    const paid = account.firstPayment?.paidAt.getTime();
    if (day30 <= now.getTime()) {
      countOrdered("eligible30d");
      if (paid !== undefined && paid >= account.createdAt.getTime() && paid < day30) countOrdered("allPaid30d");
    }
    if (day7 <= now.getTime()) {
      countOrdered("eligible7d");
      const connected = account.activationMilestone?.socialConnectedAt?.getTime();
      const saved = account.activationMilestone?.firstPostCreatedAt?.getTime();
      const published = account.activationMilestone?.firstPostPublishedAt?.getTime();
      if (connected !== undefined && connected >= account.createdAt.getTime() && connected < day7) {
        countOrdered("connected7d");
        if (saved !== undefined && saved >= connected && saved < day7) {
          countOrdered("saved7d");
          if (published !== undefined && published >= saved && published < day7) {
            countOrdered("published7d");
            if (day30 <= now.getTime()) {
              countOrdered("published7dEligible30d");
              if (paid !== undefined && paid >= published && paid < day30) countOrdered("paid30d");
            }
          }
        }
      }
    }
    const previewTool = typeof data.previewTool === "string" ? data.previewTool : "unknown";
    const dimensions: Record<string, string> =
      groupBy === "source"
        ? { source: sourceLabel, entrypoint }
        : groupBy === "campaign"
          ? { source: source.source, entrypoint, medium: source.medium, campaign: source.campaign }
          : groupBy === "entrypoint"
            ? { entrypoint }
            : groupBy === "landing_page"
              ? { landingPage: source.landingPage }
              : groupBy === "trial_days"
                ? { trialDays: duration }
                : groupBy === "preview_tool"
                  ? { previewTool }
                  : groupBy === "signup_answer"
                    ? { signupAnswer: isSignupSourceAnswer(account.signupSource) ? account.signupSource : "unanswered" }
                    : groupBy === "signup_week_source"
                      ? // Week by source and campaign, so a paid-ad spike can be isolated from normal weeks.
                        { signupWeek: week.toISOString().slice(0, 10), source: sourceLabel, campaign: source.campaign }
                      : { signupWeek: week.toISOString().slice(0, 10) };
    const key = JSON.stringify(dimensions),
      row = rows.get(key) ?? { dimensions, ...counters() };
    rows.set(key, row);
    const count = (field: keyof ReturnType<typeof counters>) => {
      row[field]++;
      totals[field]++;
    };
    count("signups");
    quality.signups++;
    if (first.source === "unknown") quality.unknownSource++;
    if (first.source === "direct") quality.directSource++;
    if (source.campaign !== "—") quality.taggedCampaign++;
    if (versioned) quality.versioned++;
    if (!account.activationMilestone) quality.missingMilestones++;
    if (!account.freeTrial) count("noTrial");
    const reached = (at: Date | null | undefined, end: Date) => !!at && at >= account.createdAt && at <= end;
    const deadline = new Date(account.createdAt.getTime() + windowDays * DAY);
    if (deadline <= now) {
      count("eligible");
      for (const [metric, field] of Object.entries(stages) as Array<
        [keyof typeof stages, (typeof stages)[keyof typeof stages]]
      >)
        if (reached(account.activationMilestone?.[field], deadline)) count(metric);
      if (versioned) {
        count("newStageEligible");
        for (const [metric, field] of Object.entries(newStages) as Array<
          [keyof typeof newStages, (typeof newStages)[keyof typeof newStages]]
        >)
          if (reached(account.activationMilestone?.[field], deadline)) count(metric);
      }
      if (reached(account.firstPayment?.paidAt, deadline)) count("paid");
    } else count("immature");
    if (account.freeTrial) {
      const expiry = account.freeTrial.expiresAt,
        paymentDeadline = new Date(expiry.getTime() + grace * DAY);
      if (paymentDeadline <= now) {
        count("expiredTrialEligible");
        if (reached(account.firstPayment?.paidAt, paymentDeadline)) count("trialPaid");
        else if (reached(account.activationMilestone?.firstPostPublishedAt, expiry)) count("expiredUnpaidPublished");
        else if (reached(account.activationMilestone?.socialConnectedAt, expiry)) count("expiredUnpaidSocialNoPublish");
        else count("expiredUnpaidNoSocial");
      }
    }
  }
  return {
    asOf: now.toISOString(),
    windowDays,
    trialGraceDays: grace,
    attribution: options.attribution ?? "first",
    groupBy,
    totals,
    quality,
    orderedFunnel: {
      totals: withDenominators(orderedTotals),
      weeks: [...orderedWeeks.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([signupWeek, counts]) => ({ signupWeek, ...withDenominators(counts) })),
    },
    definitions: {
      orderedFunnel:
        "UTC signup weeks. First connection, save and publish must be recorded in order within seven days. The paid denominator is those ordered publishers with a full 30-day observation, and payment must follow publish. The existing paid and eligible counts separately show all observed payments by signup window.",
      fixedWindow:
        "Only signups with the full window are eligible; counts are parallel milestones by signup plus the window, not a mandatory sequence.",
      newStages:
        "toolCalled, toolSucceeded, postAttempted and repeatPublished are prospective funnel-v2 stages: use newStageEligible as their denominator. Earlier cohorts are unknown, not zero-use.",
      trial:
        "Actual trial expiry plus grace determines eligibility/payment deadline; unpaid stages are measured at expiry. noTrial is all signups without a trial row.",
      attribution:
        "First touch or last identifiable touch frozen at signup; source grouping also separates signup entry. Referrer-only assistant authorization is observed entry traffic, not verified discovery or featuring.",
      signupAnswer:
        "Self-reported answer to the optional signup question, separate from first and last touch. unanswered includes accounts created before the question and people who never opened the setup guide; skipped is an explicit skip.",
      history:
        "Historical missing/deleted milestones are not fabricated. Compare matched signup dates; newly captured stages cannot explain pre-rollout history.",
    },
    rows: [...rows.values()].sort((a, b) => b.signups - a.signups),
  };
}
