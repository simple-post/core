"use client";
import Link from "next/link";

import {
  mapPlatformName,
  isFirstCommentCapablePlatform,
  hasFirstCommentPermission,
} from "@simple-post/sdk/platform-names";
import { useQueryClient, useMutation } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { getAccountDisplayName, getPlatformName } from "@/components/visual/platforms";
import { privacyLabel } from "@/lib/i18n/tiktok-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { isUncertainPostingResult } from "@/lib/posting/progress-client";
import type { TikTokPrivacyLevel } from "@/lib/tiktok/creator-info";
import type { SocialPost, ConnectedAccount } from "@/types";

function DeliveryCheck({ id, accountId }: { id: string; accountId: string }) {
  const client = useQueryClient();
  const { copy } = useUiCopy();
  const check = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/v1/posts/" + encodeURIComponent(id) + "/delivery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId }),
      });
      if (!response.ok) return "unavailable";
      const data = await response.json();
      return data.status as string;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ["posts"] }),
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" type="button" disabled={check.isPending} onClick={() => check.mutate()}>
        {copy("Recheck delivery")}
      </Button>
      <span role="status">
        {check.isError || check.data === "unavailable"
          ? copy("Not available")
          : check.data === "PROCESSING"
            ? copy("TikTok has not confirmed publication yet.")
            : null}
      </span>
    </div>
  );
}

export function DeliveryReceipts({
  post,
  accounts,
  compact = false,
  readOnly = false,
}: {
  post: SocialPost;
  accounts: ConnectedAccount[];
  compact?: boolean;
  readOnly?: boolean;
}) {
  const { copy, locale } = useUiCopy();
  const stamp = (date?: string) =>
    date && Number.isFinite(Date.parse(date))
      ? new Date(date).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
      : null;
  if (Object.keys(post.accountResults ?? {}).length === 0) return null;
  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card px-4 text-sm">
      {Object.entries(post.accountResults ?? {}).map(([id, result]) => {
        const account = accounts.find((a) => a.id === id);
        const platform = mapPlatformName(result.platform);
        const option = post.accountOptions?.[id];
        const tiktok = platform === "tiktok";
        if (compact && !tiktok && !post.firstCommentEnabled && !post.repostEnabled) return null;
        const comment = post.firstCommentResults?.[id];
        const repost = post.repostResults?.[id];
        const missing =
          account && isFirstCommentCapablePlatform(platform) && !hasFirstCommentPermission(platform, account.scope);
        const skip = !isFirstCommentCapablePlatform(platform) || option?.placement === "story" || missing;
        const status = result.platformData?.status;
        const outcome =
          status === "FAILED"
            ? copy("Failed")
            : isUncertainPostingResult(result)
              ? copy("Check Posts")
              : result.success
                ? !tiktok || status === "PUBLISH_COMPLETE" || result.postUrl
                  ? copy("Published")
                  : status === "PROCESSING"
                    ? copy("Submitted") + " · " + copy("Processing")
                    : copy("Submitted")
                : copy("Failed");
        const action = (detail: typeof comment, phase: SocialPost["firstCommentStatus"]) =>
          detail
            ? [detail.success ? copy("Posted") : copy("Failed"), stamp(detail.completedAt)].filter(Boolean).join(" · ")
            : phase === "scheduled"
              ? copy("Scheduled")
              : phase === "pending"
                ? copy("Processing")
                : phase === "failed"
                  ? copy("Not available")
                  : copy("Skipped");
        return (
          <li key={id} className="space-y-1 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <bdi className="font-medium wrap-anywhere">
                {getPlatformName(platform)} ·{" "}
                {account ? account.username || getAccountDisplayName(account) : copy("Disconnected account")}
              </bdi>
              <span>
                {[
                  outcome,
                  tiktok && privacyLabel(option?.privacyLevel as TikTokPrivacyLevel, copy),
                  stamp(result.completedAt),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            {tiktok && status === "PROCESSING" && !compact && !readOnly && (
              <DeliveryCheck id={post.id} accountId={id} />
            )}
            {tiktok && status === "FAILED" && (
              <p role="alert" className="text-destructive">
                {copy("TikTok could not process the media")}
              </p>
            )}
            {tiktok && (status === "SEND_TO_USER_INBOX" || result.platformData?.publishMode === "draft") && (
              <p>{copy("Open TikTok to finish publishing.")}</p>
            )}
            {post.firstCommentEnabled && (
              <p>
                {copy("First comment")} ·{" "}
                {comment
                  ? action(comment, post.firstCommentStatus)
                  : !result.success || skip
                    ? copy("Skipped")
                    : action(undefined, post.firstCommentStatus)}{" "}
                {missing && !comment && result.success && (
                  <Link className="text-primary underline" href="/accounts">
                    {copy("Permission required")}
                  </Link>
                )}
              </p>
            )}
            {post.repostEnabled && (
              <p>
                {copy("Auto-repost")} · {action(repost, post.repostStatus)}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
