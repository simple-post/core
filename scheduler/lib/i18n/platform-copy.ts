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
  steem: "platformPostSteem",
  vimeo: "platformPostVimeo",
  telegram: "platformPostTelegram",
  github: "githubDestination",
  farcaster: "farcasterDestination",
  matrix: "matrixDestination",
  nostr: "nostrDestination",
  wordpress: "platformPostWordPress",
  hive: "platformPostHive",
  lemmy: "platformPostLemmy",
  mastodon: "platformPostMastodon",
  misskey: "platformPostMisskey",
  forem: "platformPostForem",
};

export function platformDescriptionKey(platformId: string) {
  return descriptions[platformId];
}
