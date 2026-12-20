import { applicationSdk } from "./app-sdk.js";
import { catalog } from "./catalog.js";
import { platforms } from "./types.js";

// Gaps stay visible in plans/reports. A newly added SDK option must receive either a scenario
// or an explicit classification; schema growth must not silently shrink acceptance coverage.
const gaps: Record<string, string> = {
  "instagram.paidPartnership":
    "Publisher tests verify the Meta request for photos, carousels and Reels, the unlabeled Story leg of Reel and Story, and direct-login rejection. Automated live coverage needs a Facebook Page-linked Instagram test profile and a verifier for the native label.",
  "x.taggedUserIds":
    "SDK tests verify the X create-post payload. Live verification needs a taggable test user and readback of the tagged media.",
  "instagram.instagramTags":
    "SDK tests verify per-attachment tags. Live verification needs a public test account and a media tag readback.",
  "instagram.collaborators":
    "SDK tests verify the invitation is sent once. Live verification needs a collaborator test account that can accept the invitation.",
  "facebook.facebookMentions":
    "SDK tests verify the feed message contains the target Page ID. Live verification needs a second Page and message_tags readback.",
  "facebook.facebookTags":
    "SDK tests verify photo IDs and coordinates in the upload. Live verification needs an eligible test user ID and photo tag readback.",
  "linkedin.linkedinMentions":
    "SDK tests verify member attributes and Page commentary. Live verification needs an eligible member or organization URN and a rendered mention check.",
  "instagram.placement":
    "Mocked publishing tests cover photo Stories, Reel and Story placement, and retrying only the failed Story. Live verification needs an eligible Instagram Business account and a Story verifier.",
  "instagram.collaborators":
    "Mocked container tests send up to 3 usernames on feed photos, Reels, and carousels, and omit them from Stories. Live verification needs accepted collaborator invites.",
  "instagram.userTags":
    "Mocked container tests send photo coordinates, Story mentions, and Reel usernames. Live verification needs public accounts that can be tagged.",
  "instagram.locationId":
    "Mocked container tests send a numeric Facebook Page location ID on feed media and omit it from Stories. Live verification needs a Page with location data.",
  "instagram.shareToFeed": "Mocked Reel tests send share_to_feed. Live placement still depends on Meta eligibility.",
  "instagram.coverUrl":
    "Mocked Reel tests send a public cover URL. Live verification needs a JPEG that meets Meta's cover rules.",
  "instagram.thumbOffsetMs":
    "Mocked Reel tests send thumb_offset in milliseconds. Live verification needs a video long enough for the chosen frame.",
  "instagram.audioName": "Mocked Reel tests send audio_name. Meta allows the original audio to be renamed only once.",
  "instagram.trialGraduation":
    "Mocked Reel tests send trial_params. Live verification needs an account allowed to publish trial Reels.",
  "instagram.aiGenerated":
    "Mocked container tests send is_ai_generated. The disclosure is self-reported and is not verified against the media.",
  "instagram.productTags":
    "Mocked container tests send product_tags. Live use needs a Facebook Page connection, an Instagram Shop, and catalog permissions.",
  "instagram.brandedContentSponsorIds":
    "Mocked container tests send branded_content_sponsor_ids and the partnership label. Live use needs a Facebook Page connection and brand user IDs.",
  "instagram.poll":
    "Mocked container tests send poll_attachment on feed media. Live use needs a Facebook Page connection and a caption.",
  "instagram.commentPrompt":
    "Mocked container tests send is_comment_prompt_used on feed media. Live use needs a Facebook Page connection and a caption.",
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
