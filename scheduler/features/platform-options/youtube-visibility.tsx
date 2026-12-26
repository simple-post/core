"use client";

import { PlatformIcon } from "@/components/platform-icons";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getAccountDisplayName } from "@/components/visual/platforms";
import { mergeAccountOptions } from "@/features/platform-options/merge-account-options";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { AccountOptionsMap, ConnectedAccount } from "@/types";

export function youtubeVisibilityLabel(options: AccountOptionsMap[string] | undefined, copy: SourceCopy): string {
  const value = options?.privacyStatus;
  if (value === "public") return copy("Public");
  if (value === "unlisted") return copy("Unlisted");
  return copy("Private");
}

/** Who can watch each YouTube video. Shown in the composer because the default, Private, hides it from viewers. */
export function YouTubeVisibility({
  accounts,
  options,
  onChange,
  disabled,
}: {
  accounts: Pick<ConnectedAccount, "id" | "platform" | "username" | "displayName" | "email" | "platformAccountId">[];
  options: AccountOptionsMap;
  onChange: (options: AccountOptionsMap) => void;
  disabled?: boolean;
}) {
  const { copy } = useUiCopy();
  const channels = accounts.filter((account) => account.platform === "youtube");
  if (channels.length === 0) return null;
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{copy("YouTube visibility")}</p>
      {channels.map((account) => {
        const controlId = `youtube-visibility-${account.id}`;
        // YouTube keeps the video private until the chosen time, then makes it public.
        const timed = Boolean(options[account.id]?.publishAt);
        const value = timed ? "private" : String(options[account.id]?.privacyStatus || "private");
        return (
          <div key={account.id} className="space-y-2 rounded-lg border border-border bg-card px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={controlId} className="flex min-w-0 items-center gap-2">
                <PlatformIcon platform="youtube" className="size-4 shrink-0" />
                <span className="truncate">{getAccountDisplayName(account)}</span>
              </Label>
              <Select
                disabled={disabled || timed}
                value={value}
                onValueChange={(privacyStatus) =>
                  onChange(mergeAccountOptions(options, account.id, { privacyStatus }))
                }>
                <SelectTrigger
                  id={controlId}
                  size="sm"
                  className="w-auto min-w-36"
                  aria-describedby={`${controlId}-hint`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="public">{copy("Public")}</SelectItem>
                  <SelectItem value="unlisted">{copy("Unlisted")}</SelectItem>
                  <SelectItem value="private">{copy("Private")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p id={`${controlId}-hint`} className="text-xs text-muted-foreground">
              {timed
                ? copy("Private until the publication time set in its YouTube options, then public.")
                : value === "public"
                  ? copy("Anyone can find and watch this video.")
                  : value === "unlisted"
                    ? copy("Only people with the link can watch this video.")
                    : copy("Only you can watch this video. Choose Public to publish it for everyone.")}
            </p>
          </div>
        );
      })}
    </div>
  );
}
