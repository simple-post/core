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
  status: "ok" | "range" | "unavailable" | "permission" | "reconnect" | "error" | "empty";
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
  const now = new Date();
  let range;
  try {
    range = resolvePeriod({ ...query, timeZone: zone, now });
  } catch {
    throw new BadRequestError("Invalid report dates");
  }
  // Daily insights can lag. For rolling periods request full Pacific days and display those exact dates.
  const lastBoundary = new Date(Math.min(range.end.getTime(), now.getTime()));
  const end = addDays(calendarDateFor(lastBoundary, zone), -1);
  const rolling = /^last_(\d+)d$/u.exec(range.period);
  const start = rolling
    ? addDays(end, 1 - Number(rolling[1]))
    : range.period === "last_24h"
      ? end
      : calendarDateFor(range.start, zone);
  const report: MetaFollowerReport = {
    platform,
    status: "range",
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
  if (dates.length === 0) return report;
  const account = decryptConnectedAccountSecrets(stored);
  const access = analyticsAccountReadiness(account);
  if (isPreviewOnlyConnectedAccount(account) || !/^\d+$/u.test(account.platformAccountId))
    return { ...report, status: "unavailable" };
  if (access.missingScopes.length > 0 || access.status === "missing_permission")
    return { ...report, status: "permission" };
  if (!access.ready) return { ...report, status: access.reconnectRecommended ? "reconnect" : "unavailable" };
  const credentials = await refreshConnectedAccountIfNeeded(account, { reason: "manual" });
  if (credentials.error || !credentials.account.accessToken) return { ...report, status: "reconnect" };
  const host =
    platform === "facebook" || usesInstagramFacebookLogin(credentials.account.tokenMetadata)
      ? "graph.facebook.com"
      : "graph.instagram.com";
  const url = new URL(`https://${host}/v25.0/${account.platformAccountId}/insights`);
  const since = startOfLocalDay(start, zone).getTime() / 1000;
  const until = startOfLocalDay(addDays(end, 1), zone).getTime() / 1000;
  // A 30-day Pacific window can exceed 30 x 24 hours at fall-back.
  // Keep the full set of dates, splitting only on a local midnight.
  const split = platform === "instagram" && until - since > 30 * 86_400;
  const boundaries = split
    ? [since, startOfLocalDay(addDays(start, 15), zone).getTime() / 1000, until]
    : [since, until];
  const signal = AbortSignal.timeout(12_000);
  let gained: number | null = 0;
  let lost: number | null = 0;
  try {
    for (let i = 1; i < boundaries.length; i++) {
      url.search = new URLSearchParams({
        period: "day",
        since: String(boundaries[i - 1]),
        until: String(boundaries[i]),
        ...(platform === "facebook"
          ? { metric: facebookMetrics.join(",") }
          : { metric: "follows_and_unfollows", metric_type: "total_value", breakdown: "follow_type" }),
      }).toString();
      const response = await fetch(url.href, {
        headers: { Authorization: `Bearer ${credentials.account.accessToken}` },
        redirect: "error",
        cache: "no-store",
        signal,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        const code = error?.error?.code;
        if (response.status === 401 || code === 190) return { ...report, status: "reconnect" };
        if (response.status === 403 || code === 10 || code === 200) return { ...report, status: "permission" };
        return { ...report, status: "error" };
      }
      const result = parseFollowerMetrics(platform, await response.json(), dates);
      if (!result) return { ...report, status: "error" };
      gained = gained === null || result.gained === null ? null : gained + result.gained;
      lost = lost === null || result.lost === null ? null : lost + result.lost;
    }
    return { ...report, status: gained === null && lost === null ? "empty" : "ok", gained, lost };
  } catch {
    return { ...report, status: "error" };
  }
}
