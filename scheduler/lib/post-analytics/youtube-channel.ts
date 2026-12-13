import { isPreviewOnlyConnectedAccount, isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets, decryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { BadRequestError, NotFoundError } from "@/lib/utils/errors";

import { calendarDateFor, resolvePeriod, type AnalyticsPeriod } from "./periods";

const REPORT_TIME_ZONE = "America/Los_Angeles";
const REPORT_METRICS = [
  "estimatedMinutesWatched",
  "averageViewDuration",
  "subscribersGained",
  "subscribersLost",
] as const;

export interface YouTubeChannelReport {
  channels: { id: string; name: string }[];
  accountId: string | null;
  startDate: string;
  endDate: string;
  status: "ok" | "no_data" | "unavailable";
  metrics?: Partial<Record<(typeof REPORT_METRICS)[number], number>>;
}

function reportDate(date: Date) {
  const { year, month, day } = calendarDateFor(date, REPORT_TIME_ZONE);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export async function getYouTubeChannelReport(
  userId: string,
  workspaceId: string | null,
  query: { period?: AnalyticsPeriod; from?: string; to?: string; accountId?: string },
): Promise<YouTubeChannelReport> {
  let period;
  try {
    period = resolvePeriod({
      ...query,
      timeZone: REPORT_TIME_ZONE,
      earliest: new Date("2005-04-23T07:00:00Z"),
    });
  } catch (error) {
    throw new BadRequestError(error instanceof Error ? error.message : "Invalid report dates");
  }
  const wholeDate = /^\d{4}-\d{2}-\d{2}$/u;
  const endDate = query.to && wholeDate.test(query.to) ? query.to : reportDate(new Date(period.end.getTime() - 1));
  const rolling = /^last_(\d+)d$/u.exec(period.period);
  const startDate = rolling
    ? new Date(Date.parse(endDate) - (Number(rolling[1]) - 1) * 86_400_000).toISOString().slice(0, 10)
    : reportDate(period.start);
  const channels = await prisma.connectedAccount.findMany({
    where: { userId, workspaceId, platform: "youtube" },
    select: { id: true, displayName: true, username: true, tokenMetadata: true },
    orderBy: { id: "asc" },
  });
  const available = channels
    .filter((channel) => !isPreviewOnlyTokenMetadata(decryptTokenMetadata(channel.tokenMetadata)))
    .map((channel) => ({ id: channel.id, name: channel.displayName || channel.username || "YouTube" }));
  const accountId = query.accountId ?? available[0]?.id ?? null;
  const report: YouTubeChannelReport = { channels: available, accountId, startDate, endDate, status: "no_data" };
  if (!accountId) return report;
  if (!available.some(({ id }) => id === accountId)) throw new NotFoundError("YouTube channel not found.");

  const stored = await prisma.connectedAccount.findFirst({
    where: { id: accountId, userId, workspaceId, platform: "youtube" },
  });
  if (!stored) throw new NotFoundError("YouTube channel not found.");
  const account = decryptConnectedAccountSecrets(stored);
  if (isPreviewOnlyConnectedAccount(account)) return report;
  const credentials = await refreshConnectedAccountIfNeeded(account, { reason: "manual" });
  if (credentials.error || !credentials.account.accessToken) return { ...report, status: "unavailable" };

  const url = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
  url.search = new URLSearchParams({
    ids: "channel==MINE",
    startDate,
    endDate,
    metrics: REPORT_METRICS.join(","),
  }).toString();
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${credentials.account.accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return { ...report, status: "unavailable" };
    const { columnHeaders, rows } = (await response.json()) as {
      columnHeaders?: { name: string }[];
      rows?: unknown[][];
    };
    if (!rows?.[0]) return report;
    const values = rows[0];
    const metrics = Object.fromEntries(
      (columnHeaders ?? []).flatMap(({ name }, index) => {
        const value = values[index];
        return (REPORT_METRICS as readonly string[]).includes(name) &&
          typeof value === "number" &&
          Number.isFinite(value)
          ? [[name, value]]
          : [];
      }),
    );
    return Object.keys(metrics).length > 0 ? { ...report, status: "ok", metrics } : report;
  } catch {
    return { ...report, status: "unavailable" };
  }
}
