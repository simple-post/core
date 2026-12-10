"use client";

import type { ComponentProps } from "react";

import {
  TikTokPrivacyRow,
  TikTokSettingsView,
  tikTokCreatorUnavailable,
  type TikTokPrivacyRowProps,
} from "@/components/visual/tiktok-settings";
import { useTikTokCreatorInfo } from "@/hooks/use-tiktok-creator-info";

function WebTikTokCreatorRow({ workspaceId, ...props }: TikTokPrivacyRowProps & { workspaceId?: string | null }) {
  const unavailable = tikTokCreatorUnavailable(props.account);
  const query = useTikTokCreatorInfo(props.account.id, !unavailable, workspaceId);
  return <TikTokPrivacyRow {...props} unavailable={unavailable} query={query} />;
}

export function TikTokSettings({
  workspaceId,
  ...props
}: Omit<ComponentProps<typeof TikTokSettingsView>, "renderCreatorRow"> & { workspaceId?: string | null }) {
  return (
    <TikTokSettingsView
      {...props}
      renderCreatorRow={(row) => <WebTikTokCreatorRow {...row} workspaceId={workspaceId} />}
    />
  );
}
