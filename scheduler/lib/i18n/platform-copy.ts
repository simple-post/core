import type { MessageKey } from "./translate";

const descriptions: Partial<Record<string, MessageKey>> = {
  x: "platformPostX",
  youtube: "platformPostYouTube",
  instagram: "platformPostInstagram",
  facebook: "platformPostFacebook",
  tiktok: "platformPostTikTok",
  bluesky: "platformPostBluesky",
  threads: "platformPostThreads",
  linkedin: "platformPostLinkedIn",
  pinterest: "platformPostPinterest",
  peertube: "platformPostPeerTube",
  vimeo: "platformPostVimeo",
  telegram: "platformPostTelegram",
  slack: "slackDestination",
  farcaster: "farcasterDestination",
  matrix: "matrixDestination",
  nostr: "nostrDestination",
  wordpress: "platformPostWordPress",
  lemmy: "platformPostLemmy",
  mastodon: "platformPostMastodon",
  forem: "platformPostForem",
};

export function platformDescriptionKey(platformId: string) {
  return descriptions[platformId];
}
