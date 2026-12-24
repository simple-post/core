"use client";

import { useMemo } from "react";

import { QUOTE_CAPABLE_PLATFORMS } from "@simple-post/sdk/platform-names";
import { Info, Quote, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { getPlatformById } from "@/components/visual/platforms";
import { useUiTranslation } from "@/lib/i18n/client";
import { localizedPostStatus } from "@/lib/i18n/presentation";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { SocialPost } from "@/types";

import { QuoteCoverageNotice } from "./quote-coverage-notice";

const QUOTE_CAPABLE_PLATFORM_IDS = new Set<string>([...QUOTE_CAPABLE_PLATFORMS, "twitter"]);

function getPlatformDisplayName(platform: string): string {
  const normalized = platform.toLowerCase() === "twitter" ? "x" : platform.toLowerCase();
  return getPlatformById(normalized)?.name ?? platform;
}

interface QuotePostCardProps {
  sourcePost: Pick<SocialPost, "status" | "message" | "scheduledFor"> | null | undefined;
  isLoading: boolean;
  isError?: boolean;
  selectedPlatforms: string[];
  /** Selected platforms that support quotes but where the quoted post is not published. */
  missingPlatforms: string[];
  onRemove: () => void;
  removeDisabled?: boolean;
}

export function QuotePostCard({
  sourcePost,
  isLoading,
  isError = false,
  selectedPlatforms,
  missingPlatforms,
  onRemove,
  removeDisabled,
}: QuotePostCardProps) {
  const { copy, locale } = useUiCopy();
  const { t } = useUiTranslation();
  const fallbackPlatformNames = useMemo(() => {
    const names = selectedPlatforms
      .filter((platform) => !QUOTE_CAPABLE_PLATFORM_IDS.has(platform.toLowerCase()))
      .map((platform) => getPlatformDisplayName(platform));
    return [...new Set(names)];
  }, [selectedPlatforms]);

  return (
    <div className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
      <div className="flex items-start gap-3">
        <Quote className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">{copy("Quoting an existing post")}</p>
            {sourcePost ? (
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                {localizedPostStatus(sourcePost.status, t)}
              </span>
            ) : null}
          </div>

          {isLoading ? <p className="mt-1 text-sm text-muted-foreground">{copy("Loading quoted post…")}</p> : null}
          {!isLoading && (isError || !sourcePost) ? (
            <p className="mt-1 text-sm text-destructive">
              {copy("The quoted post could not be loaded. Remove the quote to publish this as a regular post.")}{" "}
            </p>
          ) : null}
          {!isLoading && sourcePost ? (
            <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-sm text-muted-foreground">
              {sourcePost.message || copy("No message")}
            </p>
          ) : null}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={copy("Remove quoted post")}
          disabled={removeDisabled}
          className="h-7 w-7 shrink-0 p-0"
          onClick={onRemove}>
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>

      {sourcePost?.status === "scheduled" && sourcePost.scheduledFor ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {copy(
              "The source is scheduled for {{date}}. This quote must publish later; its platform post IDs will be resolved at that time.",
              {
                date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
                  new Date(sourcePost.scheduledFor),
                ),
              },
            )}{" "}
          </span>
        </p>
      ) : null}

      {/* Replaces the general hint below, so picking an account barely moves the form. */}
      {sourcePost ? <QuoteCoverageNotice missingPlatforms={missingPlatforms} /> : null}

      {fallbackPlatformNames.length > 0 || !sourcePost || missingPlatforms.length === 0 ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {fallbackPlatformNames.length > 0 ? (
              copy("{{platforms}} do not support quotes, so those destinations receive a regular post.", {
                count: fallbackPlatformNames.length,
                platforms: new Intl.ListFormat(locale, { type: "conjunction" }).format(fallbackPlatformNames),
              })
            ) : (
              <>{copy("Selected platforms use native quotes whenever the source has a matching platform post.")}</>
            )}
          </span>
        </p>
      ) : null}
    </div>
  );
}
