"use client";

import { useCallback } from "react";

import { useAccounts } from "@/hooks/use-accounts";
import { useFeatures } from "@/hooks/use-features";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { TikTokCreatorInfo } from "@/lib/tiktok/creator-info";

import { AccountOptionsView, type AccountOptionsProps, type PinterestBoard } from "./account-options-view";

import type { Feature } from "@prisma/client";

export function AccountOptionsComponent({ workspaceId, ...props }: AccountOptionsProps) {
  const { copy } = useUiCopy();
  const { hasFeature } = useFeatures();
  const instagramPublishing = hasFeature("BIGBANG");
  const { data: accounts = [], isLoading } = useAccounts(workspaceId);
  const scope = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
  const loadBoards = useCallback(
    async (accountId: string) => {
      const response = await fetch(`/api/v1/accounts/${encodeURIComponent(accountId)}/boards${scope}`);
      const data = (await response.json().catch(() => ({}))) as { boards?: PinterestBoard[]; error?: string };
      if (!response.ok || !data.boards) throw new Error(data.error || copy("Failed to fetch boards"));
      return data.boards;
    },
    [scope, copy],
  );
  const loadTikTokCreator = useCallback(
    async (accountId: string, signal: AbortSignal) => {
      const response = await fetch(`/api/v1/accounts/${encodeURIComponent(accountId)}/tiktok/creator-info${scope}`, {
        signal,
      });
      const data = (await response.json().catch(() => ({}))) as { creatorInfo?: TikTokCreatorInfo; error?: string };
      if (!response.ok || !data.creatorInfo) throw new Error(data.error || copy("Failed to fetch TikTok creator info"));
      return data.creatorInfo;
    },
    [scope, copy],
  );
  return (
    <AccountOptionsView
      {...props}
      workspaceId={workspaceId}
      outbound={accounts.filter(
        (a) =>
          (!workspaceId || a.outboundMentionsEnabled) &&
          hasFeature(("OUTBOUND_MENTIONS_" + (a.platform === "twitter" ? "x" : a.platform).toUpperCase()) as Feature),
      )}
      accounts={accounts}
      loading={isLoading}
      loadBoards={loadBoards}
      loadTikTokCreator={loadTikTokCreator}
      instagramPublishing={instagramPublishing}
      instagramAdvanced={hasFeature("INSTAGRAM_ADVANCED")}
    />
  );
}
