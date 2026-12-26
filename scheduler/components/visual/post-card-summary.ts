import { getAccountDisplayName } from "@/components/visual/platforms";
import type { SourceCopy } from "@/lib/i18n/source-copy";

function formatDate(date: Date, locale: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(date);
}
function formatTimeAgo(date: Date, locale: string, copy: SourceCopy, timeZone?: string): string {
  const diffMs = Date.now() - date.getTime();
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return copy("just now");
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
  if (minutes < 60) return relative.format(-minutes, "minute");
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 24) return relative.format(-hours, "hour");
  const days = Math.floor(diffMs / 86_400_000);
  if (days < 30) return relative.format(-days, "day");
  return formatDate(date, locale, timeZone);
}

export function postCardDateLabel(
  post: {
    status: string;
    updatedAt?: Date | string | null;
    createdAt?: Date | string | null;
    accountSchedules?: Array<{ scheduledFor: Date | string }>;
    scheduledFor?: Date | string | null;
    publishedAt?: Date | string | null;
  },
  locale: string,
  copy: SourceCopy,
  timeZone?: string,
) {
  if (post.status === "scheduled" && post.scheduledFor) {
    const dates = [...new Set(post.accountSchedules?.map((row) => new Date(row.scheduledFor).getTime()))].sort(
      (a, b) => a - b,
    );
    if (dates.length > 1) return dates.map((at) => formatDate(new Date(at), locale, timeZone)).join(" · ");
    return formatDate(new Date(post.scheduledFor), locale, timeZone);
  }
  if (post.status === "published" && post.publishedAt)
    return copy("Published") + " · " + formatDate(new Date(post.publishedAt), locale, timeZone);
  const eventTime =
    post.status === "draft"
      ? (post.updatedAt ?? post.createdAt)
      : post.status === "failed"
        ? (post.scheduledFor ?? post.createdAt)
        : (post.publishedAt ?? post.createdAt);
  if (!eventTime) return "";
  const label = formatTimeAgo(new Date(eventTime), locale, copy, timeZone);
  if (post.status !== "draft") return label;
  const saved = copy("Saved {{date}}", { date: label });
  if (!post.scheduledFor) return saved;
  return `${copy("Planned for {{date}}", { date: formatDate(new Date(post.scheduledFor), locale, timeZone) })} · ${saved}`;
}

export function postCardAccounts(accounts: Array<Parameters<typeof getAccountDisplayName>[0]>) {
  return {
    platforms: [...new Set(accounts.map((account) => account.platform))],
    accountLabels: [
      ...accounts.slice(0, 2).map((account) => account.username || getAccountDisplayName(account)),
      ...(accounts.length > 2 ? [`+${accounts.length - 2}`] : []),
    ],
  };
}
