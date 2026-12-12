import {
  faVimeoV,
  faXTwitter,
  faYoutube,
  faInstagram,
  faFacebook,
  faTiktok,
  faTelegram,
  faLinkedin,
  faPinterest,
  faThreads,
  faBluesky,
  faDiscord,
  faGithub,
  faHive,
  faDiscourse,
  faMastodon,
  faDev,
  faWordpress,
} from "@fortawesome/free-brands-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";

import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";

export const platformIcons: Record<string, IconDefinition> = {
  peertube: {
    prefix: "fab",
    iconName: "peertube" as IconDefinition["iconName"],
    icon: [32, 32, [], "", "M5 1L18 8.5V23.5L5 31V17L16 10.5L5 4ZM20 10L30 16L20 22Z"],
  },
  steem: {
    prefix: "fab",
    iconName: "steem" as IconDefinition["iconName"],
    icon: [
      32,
      32,
      [],
      "",
      "M5 5Q-1 10 5 17Q10 22 6 27Q14 23 8 15Q3 10 5 5ZM15 1Q7 7 15 16Q21 23 16 31Q25 23 18 14Q12 7 15 1ZM25 5Q19 10 25 17Q30 22 26 27Q34 23 28 15Q23 10 25 5Z",
    ],
  },
  vimeo: faVimeoV,
  x: faXTwitter,
  youtube: faYoutube,
  instagram: faInstagram,
  facebook: faFacebook,
  tiktok: faTiktok,
  telegram: faTelegram,
  linkedin: faLinkedin,
  pinterest: faPinterest,
  threads: faThreads,
  bluesky: faBluesky,
  discord: faDiscord,
  github: faGithub,
  farcaster: {
    prefix: "fab",
    iconName: "farcaster" as IconDefinition["iconName"],
    icon: [32, 32, [], "", "M5 3h22v4H5zM1 8h30l-1 5h-2v13h2v3H19v-3h2v-8a5 5 0 0 0-10 0v8h2v3H2v-3h2V13H2z"],
  },
  nostr: {
    prefix: "fab",
    iconName: "nostr" as IconDefinition["iconName"],
    icon: [32, 32, [], "", "M3 27V5a3 3 0 0 1 5-2l15 16V5a3 3 0 0 1 6 0v22a3 3 0 0 1-5 2L9 13v14a3 3 0 0 1-6 0Z"],
  },
  matrix: {
    prefix: "fab",
    iconName: "matrix" as IconDefinition["iconName"],
    icon: [
      32,
      32,
      [],
      "",
      "M1 1h5v2H3v26h3v2H1zM31 1h-5v2h3v26h-3v2h5zM6 10h3v2q3-5 7 0q7-6 9 2v8h-4v-7q-1-5-4 0v7h-3v-7q-1-5-4 0v7H6z",
    ],
  },
  hive: faHive,
  discourse: faDiscourse,
  mastodon: faMastodon,
  // Rounded Mi monogram for the compact account and platform pickers.
  misskey: {
    prefix: "fab",
    iconName: "misskey" as IconDefinition["iconName"],
    icon: [
      64,
      64,
      [],
      "",
      "M4 51V16Q4 7 12 10L25 22L37 10Q45 7 45 16V51Q45 58 38 55Q34 54 34 51V28L28 34Q25 37 22 34L15 28V51Q15 57 9 56Q4 56 4 51ZM50 30a6 6 0 0 1 12 0V50a6 6 0 0 1-12 0ZM49 14a7 7 0 1 1 14 0a7 7 0 1 1-14 0",
    ],
  },
  forem: faDev,
  wordpress: faWordpress,
};

export function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  if (platform === "lemmy")
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        aria-hidden="true"
        className={className}
        width="1em"
        height="1em">
        <path d="M5 8C-1 6 3 0 7 3l2 2c2-1 4-1 6 0l2-2c4-3 8 3 2 5M3 13c0-5 4-8 9-8s9 3 9 8-4 8-9 8-9-3-9-8Z" />
        <circle cx="8" cy="12" r="3" />
        <circle cx="16" cy="12" r="3" />
        <path d="M11 12h2m-2 5h2" />
      </svg>
    );
  const icon = platformIcons[platform];
  if (!icon) return null;

  return <FontAwesomeIcon icon={icon} className={className} />;
}
