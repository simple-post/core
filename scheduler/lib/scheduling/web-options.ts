import type { AccountOptionsMap } from "@/types";

// Existing API-created drafts can still carry a Facebook-native schedule.
// A web submission always uses the time selected in the composer.
export function webAccountOptions(
  options: AccountOptionsMap | undefined,
  accounts: readonly { id: string; platform: string }[],
) {
  const result = { ...options };
  for (const { id, platform } of accounts) {
    if (platform !== "facebook") continue;
    const next = { ...result[id] };
    delete next.publishAt;
    result[id] = next;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

// Keep Reel preferences in the editor while sending only applicable Story options.
export function publishingAccountOptions(options: AccountOptionsMap) {
  const next = { ...options };
  for (const [id, settings] of Object.entries(options)) {
    if (settings?.placement === "story" && settings.shareToFeed !== undefined) {
      const { shareToFeed: _hidden, ...story } = settings;
      next[id] = story;
    }
  }
  return next;
}

export function restoreReelPreferences(previous: AccountOptionsMap, value: AccountOptionsMap) {
  const next = { ...value };
  for (const [id, options] of Object.entries(value)) {
    const old = previous[id];
    if (options && old?.placement === "story" && old.shareToFeed !== undefined && options.shareToFeed === undefined) {
      next[id] = { ...options, shareToFeed: old.shareToFeed };
    }
  }
  return next;
}
