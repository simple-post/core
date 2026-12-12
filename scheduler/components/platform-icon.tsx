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
  faDiscourse,
  faMastodon,
  faDev,
  faWordpress,
} from "@fortawesome/free-brands-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";

import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";

export const platformIcons: Record<string, IconDefinition> = {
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
  const icon = platformIcons[platform];
  if (!icon) return null;

  return <FontAwesomeIcon icon={icon} className={className} />;
}
