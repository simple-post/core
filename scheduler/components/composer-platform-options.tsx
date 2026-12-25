"use client";

import type { ReactNode } from "react";

import {
  isFirstCommentCapablePlatform,
  isRepostCapablePlatform,
  mapPlatformName,
} from "@simple-post/sdk/platform-names";

import { ComposerFirstComment } from "@/components/visual/composer-first-comment";
import { ComposerLinkUtm } from "@/components/visual/composer-link-utm";
import { ComposerRepost } from "@/components/visual/composer-repost";
import type { LinkUtmDraft } from "@/lib/link-utm/schema";
import type { AccountOptionsMap, ConnectedAccount } from "@/types";

import type { FirstCommentSettings, RepostSettings } from "@simple-post/sdk";

/**
 * Settings that depend on the selected platforms: campaign links, first comment,
 * auto-repost and TikTok. Every composer renders this, including the MCP App's, so a
 * new option appears in all of them. Omit a setting to hide it.
 */
export function ComposerPlatformOptions({
  accounts,
  accountOptions,
  linkUtm,
  firstComment,
  repost,
  tiktok,
}: {
  accounts: Pick<ConnectedAccount, "id" | "platform" | "scope">[];
  accountOptions?: AccountOptionsMap;
  linkUtm?: { value: LinkUtmDraft; onChange: (value: LinkUtmDraft) => void };
  firstComment?: { value: FirstCommentSettings; onChange: (value: FirstCommentSettings) => void };
  /** `always` keeps a saved setting visible after its last capable account is deselected. */
  repost?: { value: RepostSettings; onChange: (value: RepostSettings) => void; always?: boolean };
  tiktok?: ReactNode;
}) {
  return (
    <>
      {linkUtm && <ComposerLinkUtm value={linkUtm.value} onChange={linkUtm.onChange} />}
      {firstComment && accounts.some((account) => isFirstCommentCapablePlatform(account.platform)) && (
        <ComposerFirstComment
          settings={firstComment.value}
          onChange={firstComment.onChange}
          accounts={accounts}
          accountOptions={accountOptions}
        />
      )}
      {repost &&
        (repost.always || accounts.some((account) => isRepostCapablePlatform(mapPlatformName(account.platform)))) && (
          <ComposerRepost settings={repost.value} onChange={repost.onChange} />
        )}
      {tiktok}
    </>
  );
}
