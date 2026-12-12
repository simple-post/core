import { Flags } from "@oclif/core";

export const postFlags = {
  "fit-images": Flags.string({
    options: ["crop", "blur"],
    description:
      "Fit incompatible images automatically: crop trims edges; blur pads with a blurred background. No fitting prompt.",
    helpGroup: "Media",
  }),
  interactive: Flags.boolean({
    char: "i",
    default: false,
    description: "Run prompt-based interactive mode",
    helpGroup: "Workflow",
  }),
  account: Flags.string({
    multiple: true,
    description:
      "Stored account selection in the form <platform>:<alias>. Repeat to post through multiple connected accounts.",
    helpGroup: "Targets",
  }),
  "app-account-id": Flags.string({
    multiple: true,
    description:
      'SimplePost app account ID, shown by "simplepost account". Repeat to post through multiple app accounts.',
    helpGroup: "Targets",
  }),
  text: Flags.string({
    description: "Text content",
    helpGroup: "Content",
  }),
  image: Flags.string({
    multiple: true,
    description: "Image path or URL. Repeat to attach multiple images.",
    helpGroup: "Media",
  }),
  video: Flags.string({
    multiple: true,
    description: "Video path or URL. Repeat to attach multiple videos.",
    helpGroup: "Media",
  }),
  "media-json": Flags.string({
    description: "JSON array of media entries or a path to a JSON file",
    helpGroup: "JSON Input",
  }),
  "post-json": Flags.string({
    description: "Full Post payload JSON or a path to a JSON file",
    helpGroup: "JSON Input",
  }),
  "options-json": Flags.string({
    description: "PostOptions JSON or a path to a JSON file",
    helpGroup: "JSON Input",
  }),
  "log-level": Flags.string({
    description: "SDK log level (none, error, warn, info)",
    helpGroup: "Advanced",
  }),
  "strict-mode": Flags.boolean({
    allowNo: true,
    description: "Enable SDK strict mode (use --no-strict-mode to disable)",
    helpGroup: "Advanced",
  }),
  "x-reply-to-id": Flags.string({
    description: "X reply target tweet ID",
    helpGroup: "X",
  }),
  "telegram-chat-id": Flags.string({
    description: "Telegram chat ID",
    helpGroup: "Telegram",
  }),
  "telegram-parse-mode": Flags.string({
    description: "Telegram parse mode",
    helpGroup: "Telegram",
  }),
  "youtube-tags": Flags.string({
    description: "Comma-separated YouTube tags",
    hidden: true,
    helpGroup: "YouTube",
  }),
  "youtube-category-id": Flags.string({
    description: "YouTube category ID",
    hidden: true,
    helpGroup: "YouTube",
  }),
  "youtube-playlist-id": Flags.string({
    description: "Temporarily unavailable; add videos to playlists in YouTube Studio after publishing",
    hidden: true,
    helpGroup: "YouTube",
  }),
  "youtube-made-for-kids": Flags.boolean({
    allowNo: true,
    description: "Mark YouTube content as made for kids (use --no-youtube-made-for-kids to disable)",
    hidden: true,
    helpGroup: "YouTube",
  }),
  "youtube-publish-at": Flags.string({
    description: "YouTube scheduled publish timestamp",
    hidden: true,
    helpGroup: "YouTube",
  }),
  "youtube-privacy-status": Flags.string({
    description: "YouTube privacy status",
    hidden: true,
    helpGroup: "YouTube",
  }),
  "facebook-publish-at": Flags.string({
    description: "Facebook scheduled publish timestamp",
    helpGroup: "Facebook",
  }),
  "tiktok-publish-mode": Flags.string({
    description: "public: Direct Post; draft: upload to TikTok inbox to add music and publish manually",
    options: ["public", "draft"],
    helpGroup: "TikTok",
  }),
  "tiktok-auto-add-music": Flags.boolean({
    allowNo: true,
    description: "Automatically add TikTok-recommended music (photo Direct Post only)",
    helpGroup: "TikTok",
  }),
  "tiktok-title": Flags.string({ description: "TikTok title (up to 90 characters for photos)", helpGroup: "TikTok" }),
  "tiktok-description": Flags.string({
    description: "TikTok photo description (up to 4000 characters; defaults to --text)",
    helpGroup: "TikTok",
  }),
  "tiktok-photo-cover-index": Flags.integer({
    min: 0,
    max: 34,
    description: "Zero-based cover photo index (default 0)",
    helpGroup: "TikTok",
  }),
  "tiktok-privacy-level": Flags.string({
    options: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"],
    description: "TikTok creator privacy choice for Direct Post",
    helpGroup: "TikTok",
  }),
  "tiktok-visibility": Flags.string({
    description: "TikTok visibility",
    helpGroup: "TikTok",
  }),
  "tiktok-allow-comment": Flags.boolean({
    allowNo: true,
    description: "Allow TikTok comments (use --no-tiktok-allow-comment to disable)",
    helpGroup: "TikTok",
  }),
  "tiktok-allow-duet": Flags.boolean({
    allowNo: true,
    description: "Allow TikTok duets (use --no-tiktok-allow-duet to disable)",
    helpGroup: "TikTok",
  }),
  "tiktok-allow-stitch": Flags.boolean({
    allowNo: true,
    description: "Allow TikTok stitches (use --no-tiktok-allow-stitch to disable)",
    helpGroup: "TikTok",
  }),
  "linkedin-visibility": Flags.string({
    description: "LinkedIn visibility",
    helpGroup: "LinkedIn",
  }),
  "pinterest-board-id": Flags.string({
    description: "Pinterest board ID",
    helpGroup: "Pinterest",
  }),
  "pinterest-title": Flags.string({
    description: "Pinterest title",
    helpGroup: "Pinterest",
  }),
  "pinterest-description": Flags.string({
    description: "Pinterest description",
    helpGroup: "Pinterest",
  }),
  "pinterest-link": Flags.string({
    description: "Pinterest link URL",
    helpGroup: "Pinterest",
  }),
  "pinterest-alt-text": Flags.string({
    description: "Pinterest alt text",
    helpGroup: "Pinterest",
  }),
  "github-title": Flags.string({ description: "GitHub topic title", helpGroup: "GitHub Discussions" }),
  "lemmy-title": Flags.string({ description: "Lemmy title, defaults to the first nonblank line", helpGroup: "Lemmy" }),
  "lemmy-link": Flags.string({ description: "Lemmy destination link instead of an image", helpGroup: "Lemmy" }),
  "lemmy-alt-text": Flags.string({ description: "Lemmy image alt text", helpGroup: "Lemmy" }),
  "lemmy-sensitive": Flags.boolean({ description: "Mark a Lemmy post as NSFW", helpGroup: "Lemmy" }),
  "hive-title": Flags.string({
    description: "Hive post title, defaults to the first nonblank line",
    helpGroup: "Hive",
  }),
  "hive-tags": Flags.string({ description: "Up to five comma-separated Hive blog tags", helpGroup: "Hive" }),
  "discourse-title": Flags.string({ description: "Discourse topic title", helpGroup: "Discourse" }),
  "wordpress-title": Flags.string({ description: "WordPress.com post title", helpGroup: "WordPress.com" }),
  "wordpress-tags": Flags.string({
    description: "Comma-separated WordPress.com tags (max 15)",
    helpGroup: "WordPress.com",
  }),
  "mastodon-visibility": Flags.string({
    options: ["public", "unlisted", "private"],
    description: "Audience (private means followers only, defaults to your Mastodon preference)",
    helpGroup: "Mastodon",
  }),
  "mastodon-spoiler-text": Flags.string({ description: "Content warning", helpGroup: "Mastodon" }),
  "mastodon-sensitive": Flags.boolean({
    allowNo: true,
    description: "Mark attachments sensitive",
    helpGroup: "Mastodon",
  }),
  "misskey-visibility": Flags.string({
    options: ["public", "home", "followers"],
    description: "Note audience (defaults to public)",
    helpGroup: "Misskey",
  }),
  "misskey-spoiler-text": Flags.string({ description: "Content warning", helpGroup: "Misskey" }),
  "misskey-sensitive": Flags.boolean({
    allowNo: true,
    description: "Mark attachments sensitive",
    helpGroup: "Misskey",
  }),
  "misskey-local-only": Flags.boolean({
    allowNo: true,
    description: "Keep the note on your Misskey server",
    helpGroup: "Misskey",
  }),
  "peertube-title": Flags.string({ description: "Video title", helpGroup: "PeerTube" }),
  "peertube-privacy-status": Flags.string({
    description: "PeerTube privacy (defaults to private)",
    helpGroup: "PeerTube",
    options: ["private", "public", "unlisted"],
  }),
  "steem-title": Flags.string({ description: "Steem article title", helpGroup: "Steem" }),
  "steem-tags": Flags.string({
    description: "Up to five comma-separated tags. First tag is the Steemit category.",
    helpGroup: "Steem",
  }),
  "vimeo-title": Flags.string({ description: "Video title", helpGroup: "Vimeo" }),
  "vimeo-privacy-status": Flags.string({
    description: "Vimeo privacy (defaults to private)",
    helpGroup: "Vimeo",
    options: ["private", "public", "unlisted"],
  }),
  "forem-title": Flags.string({ description: "Forem article title", helpGroup: "DEV/Forem" }),
  "forem-tags": Flags.string({ description: "Comma-separated Forem tags (max 4)", helpGroup: "DEV/Forem" }),
  "forem-published": Flags.boolean({ allowNo: true, description: "Publish or save as draft", helpGroup: "DEV/Forem" }),
  "forem-canonical-url": Flags.string({ description: "Canonical article URL", helpGroup: "DEV/Forem" }),
} as const;
