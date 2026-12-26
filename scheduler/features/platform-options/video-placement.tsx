"use client";

import { useId } from "react";

import { PlatformIcon } from "@/components/platform-icons";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getAccountDisplayName } from "@/components/visual/platforms";
import { mergeAccountOptions } from "@/features/platform-options/merge-account-options";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { AccountOptionsMap, AccountOverridesMap, ConnectedAccount, MediaFile } from "@/types";

export function VideoPlacement({
  accounts,
  media,
  overrides,
  options,
  onChange,
  disabled,
  instagramPublishing = false,
}: {
  accounts: Array<
    Pick<
      ConnectedAccount,
      "id" | "platform" | "username" | "displayName" | "email" | "platformAccountId" | "instagramViaFacebook"
    >
  >;
  media: MediaFile[];
  overrides: AccountOverridesMap;
  options: AccountOptionsMap;
  onChange: (options: AccountOptionsMap) => void;
  disabled?: boolean;
  /** Photo Stories and the newer Instagram publishing controls. Video Stories stay available either way. */
  instagramPublishing?: boolean;
}) {
  const { copy } = useUiCopy();
  const headingId = useId();
  const selectedFor = (accountId: string) => overrides[accountId]?.media ?? media;
  const photoPlacement = (accountId: string) => {
    const selectedMedia = selectedFor(accountId);
    return selectedMedia.length === 1 && selectedMedia[0]?.type === "image";
  };
  const destinations = accounts.filter((account) => {
    if (account.platform !== "instagram" && account.platform !== "facebook") return false;
    const selectedMedia = selectedFor(account.id);
    const placement = options[account.id]?.placement;
    const photo =
      instagramPublishing &&
      account.platform === "instagram" &&
      selectedMedia.length === 1 &&
      selectedMedia[0]?.type === "image";
    return (
      placement === "story" ||
      placement === "both" ||
      photo ||
      (selectedMedia.length === 1 && selectedMedia[0]?.type === "video")
    );
  });
  const partnerships = accounts.filter(
    (account) =>
      account.platform === "instagram" &&
      (account.instagramViaFacebook || options[account.id]?.paidPartnership === true),
  );
  if (destinations.length === 0 && partnerships.length === 0) return null;

  return (
    <div className="space-y-4">
      {destinations.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">
            {destinations.some((account) => photoPlacement(account.id)) ? copy("Placement") : copy("Video placement")}
          </p>
          {destinations.map((account) => {
            const instagram = account.platform === "instagram";
            const photo = photoPlacement(account.id);
            const controlId = `video-placement-${account.id}`;
            const value = options[account.id]?.placement;
            return (
              <div
                key={account.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
                <Label htmlFor={controlId} className="flex min-w-0 items-center gap-2">
                  <PlatformIcon platform={account.platform} className="size-4 shrink-0" />
                  <span className="truncate">{getAccountDisplayName(account)}</span>
                </Label>
                <Select
                  disabled={disabled}
                  value={value === "both" || value === "story" ? value : "post"}
                  onValueChange={(placement) =>
                    onChange(
                      mergeAccountOptions(options, account.id, {
                        placement: placement === "post" ? undefined : placement,
                        ...(instagram && placement === "story" && { shareToFeed: undefined }),
                      }),
                    )
                  }>
                  <SelectTrigger id={controlId} size="sm" className="w-auto min-w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="post">
                      {photo ? copy("Feed only") : instagram ? copy("Reel only") : copy("Page video only")}
                    </SelectItem>
                    <SelectItem value="story">{copy("Story only")}</SelectItem>
                    <SelectItem value="both">
                      {photo
                        ? copy("Feed and Story")
                        : instagram
                          ? copy("Reel and Story")
                          : copy("Page video and Story")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            );
          })}
          {disabled && (
            <p className="text-xs text-muted-foreground">
              {copy("Retry uses the original placements and skips any that already published.")}
            </p>
          )}
        </div>
      )}
      {partnerships.length > 0 && (
        <div className="space-y-2">
          <p id={headingId} className="text-sm font-medium">
            {copy("Paid Partnership")}
          </p>
          {partnerships.map((account) => {
            const controlId = `paid-partnership-${account.id}`;
            const placement = options[account.id]?.placement;
            const photo = photoPlacement(account.id);
            const checked = options[account.id]?.paidPartnership === true;
            return (
              <div
                key={account.id}
                className="flex items-start gap-3 rounded-lg border border-border bg-card px-3 py-2">
                <Checkbox
                  id={controlId}
                  aria-labelledby={`${headingId} ${controlId}-label`}
                  aria-describedby={`${controlId}-description`}
                  className="mt-0.5"
                  checked={checked}
                  disabled={disabled || (placement === "story" && !checked)}
                  onCheckedChange={(next) =>
                    onChange(mergeAccountOptions(options, account.id, { paidPartnership: next === true || undefined }))
                  }
                />
                <div className="min-w-0 space-y-1">
                  <Label id={`${controlId}-label`} htmlFor={controlId} className="flex min-w-0 items-center gap-2">
                    <PlatformIcon platform={account.platform} className="size-4 shrink-0" />
                    <span className="truncate">{getAccountDisplayName(account)}</span>
                  </Label>
                  <p id={`${controlId}-description`} className="text-xs text-muted-foreground">
                    {placement === "story"
                      ? photo
                        ? copy(
                            "Instagram can’t apply the Paid Partnership label to a Story. Choose Feed only or Feed and Story.",
                          )
                        : copy(
                            "Instagram can’t apply the Paid Partnership label to a Story. Choose Reel only or Reel and Story.",
                          )
                      : placement === "both"
                        ? photo
                          ? copy("Instagram labels the feed post. The Story is published without the label.")
                          : copy("Instagram labels the Reel. The Story is published without the label.")
                        : copy("Apply Instagram’s Paid Partnership label to this post.")}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
