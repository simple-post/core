import type { TikTokCreatorInfo } from "./creator-info";
import type { AccountOptionsMap } from "@simple-post/sdk";

export function videoInteractionDefaults(
  creator?: Pick<TikTokCreatorInfo, "commentDisabled" | "duetDisabled" | "stitchDisabled">,
) {
  return {
    allowComment: !creator?.commentDisabled,
    allowDuet: !creator?.duetDisabled,
    allowStitch: !creator?.stitchDisabled,
  };
}

type Media = ReadonlyArray<{ type: string }>;

export function withTikTokVideoInteractionDefaults(
  accounts: ReadonlyArray<{ id: string; platform: string }>,
  accountOptions: AccountOptionsMap | undefined,
  media: Media,
  overrides?: Record<string, { media?: Media } | undefined>,
): AccountOptionsMap | undefined {
  let result = accountOptions;
  for (const { id, platform } of accounts) {
    const files = overrides?.[id]?.media ?? media;
    const options = accountOptions?.[id];
    if (
      platform.toLowerCase() === "tiktok" &&
      files.length === 1 &&
      files[0].type === "video" &&
      options?.publishMode !== "draft"
    ) {
      result = { ...result, [id]: { ...videoInteractionDefaults(), ...options } };
    }
  }
  return result;
}
