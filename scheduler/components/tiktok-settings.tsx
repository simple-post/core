"use client";

import type { ComponentProps } from "react";

import {
  TikTokPrivacyRow,
  TikTokSettingsView,
  tikTokCreatorUnavailable,
  type TikTokPrivacyRowProps,
} from "@/components/visual/tiktok-settings";
import { useTikTokCreatorInfo } from "@/hooks/use-tiktok-creator-info";

function WebTikTokCreatorRow(props: TikTokPrivacyRowProps) {
  const unavailable = tikTokCreatorUnavailable(props.account);
  const query = useTikTokCreatorInfo(props.account.id, !unavailable);
  return <TikTokPrivacyRow {...props} unavailable={unavailable} query={query} />;
}

export function TikTokSettings(props: Omit<ComponentProps<typeof TikTokSettingsView>, "renderCreatorRow">) {
  return <TikTokSettingsView {...props} renderCreatorRow={(row) => <WebTikTokCreatorRow {...row} />} />;
}
