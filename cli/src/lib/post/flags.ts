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
  document: Flags.string({
    multiple: true,
    description: "PDF document path or URL for a LinkedIn carousel.",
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
  "instagram-placement": Flags.string({
    options: ["post", "story", "both"],
    description:
      "Instagram destination for one photo or video: post (feed photo or Reel), story, or both. Facebook Stories remain video-only.",
    helpGroup: "Instagram",
  }),
  "instagram-paid-partnership": Flags.boolean({
    allowNo: true,
    description:
      "Apply Instagram's Paid Partnership label. Requires a Facebook Page connection. Stories cannot carry it.",
    helpGroup: "Instagram",
  }),
  "instagram-collaborators": Flags.string({
    description: "Comma-separated Instagram usernames to invite as collaborators (max 3). Not supported on Stories.",
    helpGroup: "Instagram",
  }),
  "instagram-location-id": Flags.string({
    description: "Numeric Facebook Page ID of a place to tag. Not supported on Stories.",
    helpGroup: "Instagram",
  }),
  "instagram-user-tags": Flags.string({
    description:
      'JSON array of photo or Story tags, for example [{"username":"friend","x":0.5,"y":0.4}]. Reels use username only.',
    helpGroup: "Instagram",
  }),
  "instagram-share-to-feed": Flags.boolean({
    allowNo: true,
    description:
      "Show a Reel on the feed as well as Reels. Use --no-instagram-share-to-feed to keep it out of the feed.",
    helpGroup: "Instagram",
  }),
  "instagram-cover-url": Flags.string({
    description: "Public HTTPS image URL used as the Reel cover.",
    helpGroup: "Instagram",
  }),
  "instagram-thumb-offset": Flags.integer({
    min: 0,
    description: "Milliseconds into a Reel or carousel video to use as the cover frame.",
    helpGroup: "Instagram",
  }),
  "instagram-audio-name": Flags.string({
    description: "Name for a Reel's original audio.",
    helpGroup: "Instagram",
  }),
  "instagram-trial": Flags.string({
    options: ["MANUAL", "SS_PERFORMANCE"],
    description:
      "Publish a Reel as a trial. MANUAL graduates in the app. SS_PERFORMANCE graduates it if it performs well.",
    helpGroup: "Instagram",
  }),
  "instagram-ai-generated": Flags.boolean({
    description: "Disclose that the Instagram post was generated or edited with AI.",
    helpGroup: "Instagram",
  }),
  "instagram-product-tags": Flags.string({
    description:
      'JSON array of product tags, for example [{"productId":"123","x":0.5,"y":0.5}]. Requires a Facebook Page connection.',
    helpGroup: "Instagram",
  }),
  "instagram-sponsor-ids": Flags.string({
    description:
      "Comma-separated numeric Instagram user IDs of brand partners (max 2). Requires a Facebook Page connection.",
    helpGroup: "Instagram",
  }),
  "instagram-poll": Flags.string({
    description:
      'JSON caption poll, for example {"optionA":"Yes","optionB":"No"}. Requires a caption and a Facebook Page connection.',
    helpGroup: "Instagram",
  }),
  "instagram-comment-prompt": Flags.boolean({
    description: "Use the caption as a comment prompt. Requires a Facebook Page connection.",
    helpGroup: "Instagram",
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
  "forem-title": Flags.string({ description: "Forem article title", helpGroup: "DEV/Forem" }),
  "forem-tags": Flags.string({ description: "Comma-separated Forem tags (max 4)", helpGroup: "DEV/Forem" }),
  "forem-published": Flags.boolean({ allowNo: true, description: "Publish or save as draft", helpGroup: "DEV/Forem" }),
  "forem-canonical-url": Flags.string({ description: "Canonical article URL", helpGroup: "DEV/Forem" }),
} as const;
