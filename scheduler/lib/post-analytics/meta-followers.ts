import { z } from "zod";

import { isPreviewOnlyConnectedAccount } from "@/lib/accounts/account-state";
import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { BadRequestError, NotFoundError } from "@/lib/utils/errors";

import {
  addDays,
  calendarDateFor,
  formatCalendarDate,
  resolvePeriod,
  startOfLocalDay,
  type AnalyticsPeriod,
} from "./periods";
import { analyticsAccountReadiness } from "./permissions";

const zone = "America/Los_Angeles";
const count = z.number().int().nonnegative();
const daily = z.object({ end_time: z.string(), value: count });
const insight = z.object({
  name: z.string(),
  values: z.array(daily).optional(),
  total_value: z
    .object({
      breakdowns: z.array(
        z.object({
          dimension_keys: z.array(z.string()),
          results: z.array(z.object({ dimension_values: z.array(z.string()), value: count })),
        }),
      ),
    })
    .optional(),
});
const facebookMetrics = ["page_daily_follows_unique", "page_daily_unfollows_unique"];
export type MetaFollowerReport = {
  platform: "instagram" | "facebook";
  start: string;
  end: string;
  gained: number | null;
  lost: number | null;
};

export function parseFollowerMetrics(platform: MetaFollowerReport["platform"], raw: unknown, dates: string[]) {
  const parsed = z.object({ data: z.array(insight) }).safeParse(raw);
  if (!parsed.success) return null;
  const { data } = parsed.data;
  if (platform === "instagram") {
    const breakdown = data
      .find((item) => item.name === "follows_and_unfollows")
      ?.total_value?.breakdowns.find((b) => b.dimension_keys.length === 1 && b.dimension_keys[0] === "follow_type");
    const value = (key: string) => breakdown?.results.find((r) => r.dimension_values[0] === key)?.value ?? null;
    return { gained: value("FOLLOWER"), lost: value("NON_FOLLOWER") };
  }
  // Page Insights labels each day by the following Pacific midnight.
  const sum = (name: string) => {
    const values = data.find((item) => item.name === name)?.values;
    if (!values || dates.length === 0) return null;
    const byDay = new Map<string, number>();
    for (const point of values) {
      const end = new Date(point.end_time);
      if (!Number.isFinite(end.getTime())) return null;
      byDay.set(formatCalendarDate(addDays(calendarDateFor(end, zone), -1)), point.value);
    }
    if (!dates.every((day) => byDay.has(day))) return null;
    return dates.reduce((total, day) => total + byDay.get(day)!, 0);
  };
  return { gained: sum(facebookMetrics[0]), lost: sum(facebookMetrics[1]) };
}

export async function metaFollowerReport(
  userId: string,
  workspaceId: string | null,
  allowedPlatforms: string[] | undefined,
  query: { accountId: string; period: AnalyticsPeriod; from?: string; to?: string },
): Promise<MetaFollowerReport> {
  const stored = await prisma.connectedAccount.findFirst({
    where: {
      id: query.accountId,
      userId,
      workspaceId,
      platform: { in: ["facebook", "instagram"].filter((p) => !allowedPlatforms || allowedPlatforms.includes(p)) },
    },
  });
  if (!stored || (stored.platform !== "facebook" && stored.platform !== "instagram")) throw new NotFoundError();
  const platform = stored.platform;
  let range;
  try {
    range = resolvePeriod({ ...query, timeZone: zone });
  } catch {
    throw new BadRequestError("Invalid report dates");
  }
  // Daily insights can lag. For rolling periods request full Pacific days and display those exact dates.
  const rollingWindow = /^last_(24h|\d+d)$/u.test(range.period);
  const lastDate = calendarDateFor(new Date(range.end.getTime() - 1), zone);
  const end = rollingWindow ? addDays(lastDate, -1) : lastDate;
  const rolling = /^last_(\d+)d$/u.exec(range.period);
  const start = rolling
    ? addDays(end, 1 - Number(rolling[1]))
    : range.period === "last_24h"
      ? end
      : calendarDateFor(range.start, zone);
  const report: MetaFollowerReport = {
    platform,
    start: formatCalendarDate(start),
    end: formatCalendarDate(end),
    gained: null,
    lost: null,
  };
  const dates: string[] = [];
  for (let day = start; formatCalendarDate(day) <= report.end; day = addDays(day, 1)) {
    if (dates.length >= 30) return report;
    dates.push(formatCalendarDate(day));
  }
  const account = decryptConnectedAccountSecrets(stored);
  const access = analyticsAccountReadiness(account);
  if (
    isPreviewOnlyConnectedAccount(account) ||
    !access.ready ||
    access.missingScopes.length > 0 ||
    !/^\d+$/u.test(account.platformAccountId)
  )
    return report;
  const credentials = await refreshConnectedAccountIfNeeded(account, { reason: "manual" });
  if (credentials.error || !credentials.account.accessToken) return report;
  const host =
    platform === "facebook" || usesInstagramFacebookLogin(credentials.account.tokenMetadata)
      ? "graph.facebook.com"
      : "graph.instagram.com";
  const url = new URL(`https://${host}/v25.0/${account.platformAccountId}/insights`);
  url.search = new URLSearchParams({
    period: "day",
    since: String(startOfLocalDay(start, zone).getTime() / 1000),
    until: String(startOfLocalDay(addDays(end, 1), zone).getTime() / 1000),
    ...(platform === "facebook"
      ? { metric: facebookMetrics.join(",") }
      : { metric: "follows_and_unfollows", metric_type: "total_value", breakdown: "follow_type" }),
  }).toString();
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${credentials.account.accessToken}` },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return report;
    return { ...report, ...parseFollowerMetrics(platform, await response.json(), dates) };
  } catch {
    return report;
  }
}
