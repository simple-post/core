"use client";

import { useState } from "react";

import Link from "next/link";

import { AlertCircle, CheckCircle2, ExternalLink, LoaderCircle, XCircle } from "lucide-react";

import { DeliveryReceipts } from "@/components/delivery-receipts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { UiCopy } from "@/components/ui-copy";
import { youtubeVisibilityLabel } from "@/features/platform-options/youtube-visibility";
import { useAccounts } from "@/hooks/use-accounts";
import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { getPlatformById } from "@/lib/config";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { isUncertainPostingResult, type PostingProgressResult } from "@/lib/posting/progress-client";
import type { AccountOptionsMap, SocialPost } from "@/types";

import { PlatformIcon } from "./platform-icons";

interface PostLinksModalProps {
  /** The submitted options, to say who can watch a YouTube video. */
  accountOptions?: AccountOptionsMap;
  receipt?: SocialPost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  results: PostingProgressResult[];
  posting?: boolean;
  requestError?: string;
  outcomeUncertain?: boolean;
  /** The saved SimplePost post, rather than a provider's post ID. */
  postId?: string;
  onRecover?: (returnTo: string, accountIds: string[]) => boolean;
  onEditFailed?: (accountIds: string[]) => void;
}

function getPlatformDisplayName(platform: string): string {
  const normalizedPlatform = platform.toLowerCase() === "twitter" ? "x" : platform.toLowerCase();
  const config = getPlatformById(normalizedPlatform);
  return config?.name || platform;
}

function getPrimaryPostUrl(result: PostingProgressResult): string | undefined {
  return result.postUrl || result.threadResults?.find((segment) => segment.success && segment.postUrl)?.postUrl;
}

export function PostLinksModal({
  accountOptions,
  receipt,
  open,
  onOpenChange,
  results,
  posting = false,
  requestError,
  outcomeUncertain = false,
  postId,
  onRecover,
  onEditFailed,
}: PostLinksModalProps) {
  const { copy } = useUiCopy();
  const [recoveryError, setRecoveryError] = useState(false);
  const { data: accounts = [] } = useAccounts();
  const uncertainPosts = results.filter((result) => isUncertainPostingResult(result));
  const knownPosts = results.filter((result) => !isUncertainPostingResult(result));
  const successfulPosts = knownPosts.filter((result) => result.success === true);
  const hasUncertainOutcome = outcomeUncertain || uncertainPosts.length > 0;
  const failedPosts = knownPosts.filter((result) => result.success === false);
  const pendingPosts = knownPosts.filter((result) => result.success === undefined);
  const completedPosts = successfulPosts.length + failedPosts.length + uncertainPosts.length;
  const isPosting = posting || pendingPosts.length > 0;
  const progress = results.length > 0 ? (completedPosts / results.length) * 100 : 0;
  const hasTikTokTarget = results.some((result) => result.platform.toLowerCase() === "tiktok");

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (isPosting && !nextOpen) return;
        onOpenChange(nextOpen);
      }}>
      <DialogContent
        className="max-h-[90dvh] max-w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-lg"
        showCloseButton={!isPosting}
        onEscapeKeyDown={(event) => {
          if (isPosting) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (isPosting) event.preventDefault();
        }}>
        <DialogHeader>
          <div className="section-kicker">
            <span className="section-kicker-dot" />
            <span className="section-kicker-label">{isPosting ? copy("Progress") : copy("Results")}</span>
          </div>
          <DialogTitle className="text-xl tracking-[-0.025em]">
            {isPosting ? copy("Posting your content") : copy("Posting results")}
          </DialogTitle>
          <DialogDescription aria-live="polite">
            {requestError ??
              (isPosting
                ? completedPosts === results.length
                  ? copy("Posting complete. Finishing up…")
                  : copy("{{completed, number}} of {{count, number}} platforms complete.", {
                      completed: completedPosts,
                      count: results.length,
                    })
                : hasUncertainOutcome
                  ? copy("Final posting status could not be confirmed. Check Posts before retrying.")
                  : failedPosts.length > 0 && successfulPosts.length > 0
                    ? copy("{{completed, number}} completed. {{count, number}} destinations need attention.", {
                        completed: successfulPosts.length,
                        count: failedPosts.length,
                      })
                    : successfulPosts.length > 0
                      ? hasTikTokTarget
                        ? copy("Submitted")
                        : copy("Successfully completed for {{count, number}} platforms.", {
                            count: successfulPosts.length,
                          })
                      : failedPosts.length > 0
                        ? copy("Your post needs attention. Review the details below.")
                        : copy("Posting completed."))}
          </DialogDescription>
        </DialogHeader>

        <div className="max-w-full space-y-2 overflow-hidden">
          {isPosting && (
            <Progress
              value={progress}
              aria-label={copy("{{completed, number}} of {{count, number}} platforms complete.", {
                completed: completedPosts,
                count: results.length,
              })}
            />
          )}

          {results.map((result) => {
            const uncertain = isUncertainPostingResult(result);
            const warning = uncertain
              ? result.placementResults?.find(isUncertainPostingResult)?.message ||
                result.threadResults?.find(isUncertainPostingResult)?.message ||
                result.message ||
                (result.uncertain
                  ? copy(
                      "We lost the connection while publishing. Open Posts to check whether it published before trying again.",
                    )
                  : copy("Final posting status could not be confirmed. Check Posts before retrying."))
              : undefined;
            const isThread = result.threadResults && result.threadResults.length > 0;
            const totalSegments = isThread ? result.threadResults!.length : 1;
            const succeededSegments = isThread
              ? result.threadResults!.filter((s) => s.success).length
              : result.success
                ? 1
                : 0;
            const postUrl = getPrimaryPostUrl(result);
            const needsReconnect =
              result.error === "CREDENTIALS_ERROR" ||
              accounts.find((account) => account.id === result.accountId)?.credentialStatus?.action === "reconnect";
            const editHref = postId ? `/posts/${encodeURIComponent(postId)}/edit` : "/schedule";

            return (
              <div
                key={result.accountId}
                className="flex min-h-14 min-w-0 items-start gap-3 overflow-hidden rounded-lg border border-border bg-secondary/40 px-3 py-2">
                <div className="flex w-5 flex-shrink-0 items-center justify-center pt-1.5">
                  {uncertain ? (
                    <AlertCircle className="h-5 w-5 text-amber-500" />
                  ) : result.success === undefined ? (
                    <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" />
                  ) : result.success ? (
                    <CheckCircle2 className="h-5 w-5 text-primary" />
                  ) : (
                    <XCircle className="h-5 w-5 text-destructive" />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center justify-between gap-2 overflow-hidden">
                    <div className="flex min-w-0 items-center gap-2 overflow-hidden">
                      <PlatformIcon platform={result.platform} className="h-4 w-4 flex-shrink-0" />
                      <span className="shrink-0 text-sm font-medium">{getPlatformDisplayName(result.platform)}</span>
                      {result.accountName && (
                        <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                          {result.accountName}
                        </span>
                      )}
                      {isThread && (
                        <span className="flex-shrink-0 font-mono text-xs text-muted-foreground">
                          {copy("{{completed, number}}/{{count, number}} posts", {
                            completed: succeededSegments,
                            count: totalSegments,
                          })}
                        </span>
                      )}
                    </div>

                    <div className="flex h-8 w-20 flex-shrink-0 items-center justify-end">
                      {uncertain ? (
                        <span className="text-xs text-amber-500">{copy("Check status")}</span>
                      ) : result.success === undefined ? (
                        <span className="text-xs text-muted-foreground">{copy("Posting…")}</span>
                      ) : result.success && postUrl ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 w-20 justify-end gap-2 px-0"
                          onClick={() => window.open(postUrl, "_blank", "noopener,noreferrer")}>
                          <UiCopy
                            source="<part1></part1>View"
                            components={{ part1: <ExternalLink className="h-4 w-4" /> }}
                          />
                        </Button>
                      ) : result.success ? (
                        <span className="text-xs text-primary" title={result.message}>
                          {result.message || result.platform === "tiktok" ? copy("Submitted") : copy("Posted")}
                        </span>
                      ) : (
                        <span className="text-xs text-destructive">{copy("Failed")}</span>
                      )}
                    </div>
                  </div>
                  {result.accountName && (
                    <p className="truncate text-xs text-muted-foreground sm:hidden">{result.accountName}</p>
                  )}
                  {result.placementResults?.length ? (
                    <ul className="mt-1 space-y-1">
                      {result.placementResults.map((placement) => (
                        <li key={placement.placement} className="flex flex-wrap items-center gap-x-2 text-xs">
                          <span>
                            {placement.placement === "story"
                              ? copy("Story")
                              : result.platform === "instagram"
                                ? result.instagramPhoto
                                  ? copy("Feed")
                                  : copy("Reel")
                                : copy("Page video")}
                          </span>
                          {isUncertainPostingResult(placement) ? (
                            <span className="text-amber-500">{copy("Check status")}</span>
                          ) : (
                            <span className={placement.success ? "text-primary" : "text-destructive"}>
                              {placement.success ? copy("Posted") : copy("Failed")}
                            </span>
                          )}
                          {placement.postUrl && (
                            <a href={placement.postUrl} target="_blank" rel="noopener noreferrer" className="underline">
                              {copy("View")}
                            </a>
                          )}
                          {!placement.success && placement.message && placement.message !== warning && (
                            <span className="break-words text-muted-foreground">{placement.message}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {result.platform === "youtube" && result.success && !uncertain && accountOptions && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {copy("YouTube visibility")} · {youtubeVisibilityLabel(accountOptions[result.accountId], copy)}
                    </p>
                  )}
                  {result.success && !uncertain && result.message && (
                    <p className="mt-1 text-xs text-muted-foreground">{result.message}</p>
                  )}
                  {(result.success === false || uncertain) && (
                    <div className="mt-2 space-y-2">
                      <p className="break-words text-sm text-foreground">
                        {warning ||
                          result.message ||
                          (result.error && !/^[A-Z][A-Z_0-9]+$/.test(result.error)
                            ? result.error
                            : needsReconnect
                              ? copy("Reconnect this account before trying again.")
                              : copy("Publishing failed. Review this post before trying again."))}
                      </p>
                      {!isPosting && !hasUncertainOutcome && (
                        <div className="flex flex-wrap gap-2">
                          {needsReconnect && (
                            <Button asChild size="sm">
                              <Link
                                data-keeps-draft=""
                                href={reconnectHref(result.accountId, editHref)}
                                onClick={(event) => {
                                  if (
                                    onRecover?.(
                                      editHref,
                                      failedPosts.map((post) => post.accountId),
                                    ) === false
                                  ) {
                                    event.preventDefault();
                                    setRecoveryError(true);
                                  }
                                }}>
                                {copy("Reconnect account")}{" "}
                              </Link>
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {/* Summary */}
          {failedPosts.length > 0 && successfulPosts.length > 0 && !hasUncertainOutcome && !isPosting && (
            <p className="pt-1 text-xs text-muted-foreground">
              {copy("Only failed destinations will be selected for retry.")}
            </p>
          )}
          {recoveryError && (
            <p role="alert" className="text-sm text-destructive">
              {copy(
                "Your edits could not be saved in this browser. Close this dialog and save your work before continuing.",
              )}{" "}
            </p>
          )}
          <div className="pt-3 mt-2 border-t border-border flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.08em]">
            <span className="text-muted-foreground">{copy("Total")}</span>
            <div className="flex items-center gap-3">
              {successfulPosts.length > 0 && (
                <span className="text-primary">
                  {copy("{{count, number}} success", { count: successfulPosts.length })}
                </span>
              )}
              {failedPosts.length > 0 && (
                <span className="text-destructive">
                  {copy("{{count, number}} failed", { count: failedPosts.length })}
                </span>
              )}
              {pendingPosts.length > 0 && (
                <span className="text-muted-foreground">
                  {copy("{{count, number}} posting", { count: pendingPosts.length })}
                </span>
              )}
              {uncertainPosts.length > 0 && (
                <span className="text-amber-500">
                  {copy("{{count, number}} unknown", { count: uncertainPosts.length })}
                </span>
              )}
            </div>
          </div>

          {receipt && (receipt.firstCommentEnabled || receipt.repostEnabled || hasTikTokTarget) && (
            <DeliveryReceipts compact post={receipt} accounts={accounts} />
          )}
          {hasTikTokTarget && (
            <p className="rounded-lg border border-border bg-secondary/40 p-3 text-xs text-muted-foreground">
              {copy("TikTok may take a few minutes to process your content before it is visible on your profile.")}{" "}
            </p>
          )}
        </div>

        <DialogFooter className="min-h-9 flex-row flex-wrap justify-end sm:justify-end">
          <Button
            variant={failedPosts.length > 0 || hasUncertainOutcome ? "outline" : "default"}
            className={isPosting ? "invisible" : undefined}
            aria-hidden={isPosting}
            tabIndex={isPosting ? -1 : 0}
            onClick={() => onOpenChange(false)}>
            {copy("Done")}{" "}
          </Button>
          {!isPosting && hasUncertainOutcome && (
            <Button asChild>
              <Link href={postId ? `/posts/${encodeURIComponent(postId)}` : "/?tab=past"}>{copy("Check Posts")}</Link>
            </Button>
          )}
          {!isPosting &&
            !hasUncertainOutcome &&
            failedPosts.length > 0 &&
            (onEditFailed ? (
              <Button
                onClick={() => {
                  onEditFailed(failedPosts.map((post) => post.accountId));
                  onOpenChange(false);
                }}>
                {copy("Edit and retry")}{" "}
              </Button>
            ) : postId ? (
              <Button asChild>
                <Link href={`/posts/${encodeURIComponent(postId)}/edit`}>{copy("Edit and retry")}</Link>
              </Button>
            ) : (
              <Button onClick={() => onOpenChange(false)}>{copy("Edit post")}</Button>
            ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
