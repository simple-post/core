import { hasFirstCommentPermission, isFirstCommentCapablePlatform } from "@simple-post/sdk";
import { mapPlatformName } from "@simple-post/sdk/platform-names";

import type { AccountCommentTarget } from "@/lib/posting";
import type { AccountOptionsMap, AccountPublishResult, AccountResultsMap } from "@/types";

export interface FirstCommentTargetAccount {
  id: string;
  platform: string;
  scope?: string | null;
}

export interface FirstCommentTargetSource {
  accountResults: unknown;
  accountOptions?: unknown;
  accounts: FirstCommentTargetAccount[];
}

/**
 * Turns a single account's publish result into a first-comment target, or null
 * if the account cannot receive a first comment (failed publish, missing post
 * id, unsupported platform, missing comment permission scope, Story-only
 * placement, or — for Bluesky — missing uri/cid).
 */
export function buildFirstCommentTargetFromResult(
  accountId: string,
  platform: string,
  scope: string | null | undefined,
  result: AccountPublishResult | undefined,
  accountOptions?: AccountOptionsMap | null,
): AccountCommentTarget | null {
  const mapped = mapPlatformName(platform);
  if (!result?.success || !isFirstCommentCapablePlatform(mapped) || !hasFirstCommentPermission(mapped, scope)) {
    return null;
  }

  if (mapped === "facebook" || mapped === "instagram") {
    const placement = accountOptions?.[accountId]?.placement;
    if (placement === "story") {
      return null;
    }
    const postPlacement = result.placementResults?.find((entry) => entry.placement === "post" && entry.success);
    const postId = postPlacement?.postId ?? result.postId;
    if (!postId) return null;
    return {
      accountId,
      postId,
      postUrl: postPlacement?.postUrl ?? result.postUrl,
    };
  }

  if (!result.postId) {
    return null;
  }

  if (mapped === "bluesky") {
    const platformData = result.platformData as { uri?: string; cid?: string } | undefined;
    if (!platformData?.uri || !platformData.cid) {
      return null;
    }
    return {
      accountId,
      postId: result.postId,
      postUrl: result.postUrl,
      uri: platformData.uri,
      cid: platformData.cid,
    };
  }

  return {
    accountId,
    postId: result.postId,
    postUrl: result.postUrl,
  };
}

export function buildFirstCommentTargets(source: FirstCommentTargetSource): AccountCommentTarget[] {
  const accountResults = (source.accountResults as AccountResultsMap | null) ?? {};
  const accountOptions = (source.accountOptions as AccountOptionsMap | null) ?? undefined;

  return source.accounts.flatMap((account) => {
    const target = buildFirstCommentTargetFromResult(
      account.id,
      account.platform,
      account.scope,
      accountResults[account.id],
      accountOptions,
    );
    return target ? [target] : [];
  });
}
