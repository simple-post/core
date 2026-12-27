"use client";

import Link from "next/link";

import { getAccountDisplayName, getPlatformName } from "@/components/visual/platforms";
import { youtubeVisibilityLabel } from "@/features/platform-options/youtube-visibility";
import { privacyLabel } from "@/lib/i18n/tiktok-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { TikTokPrivacyLevel } from "@/lib/tiktok/creator-info";
import type { ValidationResultByPlatform } from "@/lib/validation/post-validation";
import type { AccountOptionsMap, AccountOverridesMap, ConnectedAccount } from "@/types";

export function DestinationSummary({
  workspace,
  accounts,
  validation,
  options,
  overrides,
  advancedHref,
  draft,
  checking,
  failed,
  saved,
}: {
  workspace?: string;
  accounts: ConnectedAccount[];
  validation?: Pick<ValidationResultByPlatform, "results" | "summary"> | null;
  options?: AccountOptionsMap;
  overrides?: AccountOverridesMap;
  advancedHref?: (id: string) => string;
  draft?: boolean;
  checking?: boolean;
  failed?: boolean;
  saved?: boolean;
}) {
  const { copy } = useUiCopy();
  if (accounts.length === 0) return null;
  return (
    <section className="space-y-2 rounded-xl border border-border bg-card px-4 py-3 text-sm">
      <h3 className="font-semibold">
        {copy("Posting as")} · <bdi>{workspace || copy("Personal Workspace")}</bdi>
      </h3>
      <ul className="divide-y divide-border">
        {accounts.map((account) => {
          const { id, platform } = account;
          const result = validation?.results.find((row) => row.accountId === id);
          const option = options?.[id];
          const audience =
            platform === "tiktok"
              ? privacyLabel(option?.privacyLevel as TikTokPrivacyLevel, copy)
              : platform === "youtube"
                ? youtubeVisibilityLabel(option, copy)
                : null;
          const blocked = result && !result.isValid;
          const attention = account.credentialStatus?.severity === "error";
          const field =
            blocked && result.errors.some((e) => e.code === "pinterest_board_required")
              ? "pinterest-boardId"
              : blocked && result.errors.some((e) => e.code === "tiktok_privacy_status_required")
                ? "visibility"
                : null;
          const tags = [
            audience,
            overrides?.[id] && copy("Custom content"),
            option && Object.keys(option).length > 0 && copy("Options set"),
          ].filter(Boolean);
          return (
            <li key={id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 py-2">
              <bdi className="min-w-0 flex-1 basis-40 font-medium wrap-anywhere">
                {getPlatformName(platform)} · <bdi>{account.username || getAccountDisplayName(account)}</bdi>
              </bdi>
              {tags.length > 0 && (
                <span className="text-muted-foreground">
                  {tags.join(" · ")}
                  {saved === false && overrides?.[id] && " · " + copy("Unsaved changes")}
                </span>
              )}
              {attention ? (
                <span className="text-destructive">{copy("Check connection")}</span>
              ) : (
                result && (
                  <span className={blocked ? "text-destructive" : "text-muted-foreground"}>
                    {blocked
                      ? // Setup means a choice is missing. Anything else is a problem with the post itself.
                        field
                        ? copy("Needs setup")
                        : copy("Needs attention")
                      : failed
                        ? copy("Validation failed")
                        : checking
                          ? copy("Validating...")
                          : validation?.summary.errors.some((issue) => issue.platform === "common")
                            ? null
                            : copy("Ready")}
                  </span>
                )
              )}
              {advancedHref && (
                <Link
                  className="text-primary underline underline-offset-4"
                  href={advancedHref(id) + (field ? "#" + id + "-" + field : "")}>
                  {field === "pinterest-boardId"
                    ? copy("Select a board")
                    : field
                      ? copy("Select privacy status")
                      : copy("Customize")}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
      {draft && validation && !validation.summary.isValid && (
        <p>{copy("You can save this draft and finish setup before publishing.")}</p>
      )}
    </section>
  );
}
