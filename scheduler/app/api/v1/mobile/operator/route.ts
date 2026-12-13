import { NextRequest, NextResponse } from "next/server";

import { hasAnalyticsAdminAccess } from "@/lib/analytics/admin";
import { buildLandingReport } from "@/lib/analytics/landing-report";
import { openAiAdsConfigured, OPENAI_ADS_KINDS } from "@/lib/analytics/openai-ads";
import { acquisitionAccounts, experimentReport } from "@/lib/analytics/operator-reports";
import { acquisitionLabels, buildAcquisitionReport, cohortRange } from "@/lib/analytics/report";
import { env } from "@/lib/env";
import { EXPERIMENT_IDS } from "@/lib/experiments/contract";
import { wilson } from "@/lib/experiments/report";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/** Read the same role grant, cohorts and bounded results as the two operator pages. */
export async function GET(req: NextRequest) {
  try {
    if (env.SELF_HOSTED) return new NextResponse(null, { status: 404, headers });
    const { user } = await requireBrowserSession(req);
    if (!(await hasAnalyticsAdminAccess(user.id))) return new NextResponse(null, { status: 404, headers });
    const params = req.nextUrl.searchParams;
    const kind = params.get("report");
    if (kind === "access") return NextResponse.json({ enabled: true, experiments: EXPERIMENT_IDS }, { headers });
    if (kind !== "acquisition" && kind !== "experiment")
      return NextResponse.json({ error: "Choose a report." }, { status: 400, headers });
    let range;
    try {
      range = cohortRange(params.get("from") ?? undefined, params.get("to") ?? undefined);
    } catch {
      return NextResponse.json({ error: "Choose valid UTC dates within a 366-day period." }, { status: 400, headers });
    }
    if (kind === "experiment") {
      const experiment = params.get("experiment") ?? EXPERIMENT_IDS[1];
      if (!(EXPERIMENT_IDS as readonly string[]).includes(experiment))
        return new NextResponse(null, { status: 404, headers });
      const report = await experimentReport(experiment, range);
      if (!report) return NextResponse.json({ error: "Choose a smaller date range." }, { status: 400, headers });
      return NextResponse.json(
        {
          ...report,
          rows: report.rows.map((row) => ({ ...row, signupInterval: wilson(row.signups7d, row.mature7d) })),
        },
        { headers },
      );
    }
    const accounts = await acquisitionAccounts(range);
    if (accounts.length > 10_000)
      return NextResponse.json({ error: "Choose a smaller signup cohort." }, { status: 400, headers });
    const sources = buildAcquisitionReport(accounts);
    const paid = accounts
      .flatMap((account) =>
        account.firstPayment
          ? [
              {
                name: account.name,
                email: account.email,
                ...acquisitionLabels(account.acquisition),
                signup: account.createdAt,
                trialStarted: account.freeTrial?.startsAt,
                firstPaid: account.firstPayment.paidAt,
                firstPlan: account.firstPayment.planKey,
                currentStatus: account.subscription?.status ?? null,
              },
            ]
          : [],
      )
      .sort((a, b) => +b.firstPaid - +a.firstPaid);
    return NextResponse.json(
      {
        signups: accounts.length,
        paid: paid.length,
        trials: sources.reduce((sum, row) => sum + row.trials, 0),
        sources,
        landing: buildLandingReport(accounts),
        customers: paid.slice(0, 100),
        ads: {
          configured: openAiAdsConfigured(),
          permission: accounts.filter((a) => a.openAiAdsMeasurement && !a.openAiAdsMeasurement.permissionRevokedAt)
            .length,
          errors: accounts.filter((a) => a.openAiAdsMeasurement?.lastError).length,
          events: OPENAI_ADS_KINDS.map((kind) => ({
            kind,
            accepted: accounts.filter((a) => a.openAiAdsMeasurement?.reportedKinds.includes(kind)).length,
            skipped: accounts.filter((a) => a.openAiAdsMeasurement?.skippedKinds.includes(kind)).length,
          })),
        },
      },
      { headers },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
