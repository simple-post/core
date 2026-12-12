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
  forem: faDev,
  wordpress: faWordpress,
};

export function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  const icon = platformIcons[platform];
  if (!icon) return null;

  return <FontAwesomeIcon icon={icon} className={className} />;
}
