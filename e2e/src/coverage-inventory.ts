import { applicationSdk } from "./app-sdk.js";
import { catalog } from "./catalog.js";
import { platforms } from "./types.js";

// Gaps stay visible in plans/reports. A newly added SDK option must receive either a scenario
// or an explicit classification; schema growth must not silently shrink acceptance coverage.
const gaps: Record<string, string> = {
  "instagram.paidPartnership":
    "Publisher tests verify the Meta request for photos, carousels and Reels, the unlabeled Story leg of Reel and Story, and direct-login rejection. Automated live coverage needs a Facebook Page-linked Instagram test profile and a verifier for the native label.",
  "instagram.placement":
    "Mocked publishing tests cover Reel and Story placement and retrying only the failed Story. Live verification needs an eligible Instagram Business account and a Story verifier.",
  "facebook.placement":
    "Mocked publishing tests cover the Page Story upload and publish flow. Live verification needs a Page with Story publishing permission and a Story verifier.",
  "facebook.publishAt":
    "Platform-native scheduling needs a separate owner scheduled-post verifier; SimplePost scheduling is covered.",
  "youtube.publishAt":
    "Platform-native private-to-public transition is not yet covered by the live scheduler scenarios.",
  "youtube.playlistId":
    "YouTube playlist publishing is paused because it needs unapproved OAuth scopes; the catalog scenario remains retained for coverage.",
  "youtube.thumbnailPath":
    "Custom thumbnail content is covered through URL input and the UI file picker; this local CLI option variant remains untested live.",
  "tiktok.visibility": "Legacy audience alias; live cases exercise explicit privacyLevel values.",
  "bluesky.replyTo": "Thread chaining is covered; direct nested root/parent input remains untested live.",
  "linkedin.title":
    "LinkedIn PDF carousel publishing is gated behind the private BIGBANG pilot and covered by mocked SDK publisher and scheduler feature-gate tests; live verification needs a BIGBANG-enabled LinkedIn account.",
};
const defaults: Record<string, string[]> = {
  "telegram.chatId": ["telegram.smoke"],
  "pinterest.boardId": ["pinterest.smoke"],
};
export function optionCoverage() {
  const { PostOptionsSchema } = applicationSdk();
  return platforms.flatMap((platform) => {
    const shape = PostOptionsSchema.shape[platform].unwrap().shape;
    return Object.keys(shape).map((option) => {
      const key = `${platform}.${option}`;
      const definitions = catalog.filter((s) => s.platform === platform && Object.hasOwn(s.options, option));
      const scenarios = definitions.map((s) => s.id);
      scenarios.push(...(defaults[key] ?? []));
      return {
        key,
        status:
          option === "credentials"
            ? "account-setup"
            : scenarios.length
              ? "scenario"
              : gaps[key]
                ? "gap"
                : "unclassified",
        scenarios,
        reason: gaps[key] ?? definitions.find((s) => s.unsupportedReason)?.unsupportedReason,
      };
    });
  });
}
