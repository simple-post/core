# Changelog

All notable changes to SimplePost are recorded here. The SDK and CLI follow
[Semantic Versioning](https://semver.org/); repository-wide entries also cover
the Scheduler, MCP server, and self-hosted HTTP server.

## [Unreleased]

### Added

- Make custom app in `integrations/make`, in the Make Apps Editor local-development format. It adds instant triggers for published and failed posts, post search, get, create, validate and delete modules, media upload, an account list and selector, and a universal **Make an API call** module. See the [publishing guide](integrations/make/PUBLISHING.md).
- Post analytics across platforms: views, reach, likes, comments, shares, quotes, saves, clicks, profile visits, follows and watch time mapped onto one model (`getPostAnalytics`, `getAccountAnalytics`, `@simple-post/sdk/analytics`). Unreported metrics stay absent, never zero. A `signal` (`AbortSignal`) cancels a read and stops further requests. See `docs/post-analytics/`.
- Scheduler Analytics dashboard (periods, previous-period comparison, platform drill-down, top posts, best time to post, follower growth, sortable post table) and a Performance panel on every published post, backed by cached analytics with age-based refresh and snapshots.
- Analytics HTTP endpoints (`/api/v1/posts/{id}/analytics`, `/api/v1/analytics/{summary,posts,accounts,refresh}`), MCP tools (`get_analytics_summary`, `list_post_analytics`, `get_post_analytics`, `get_account_analytics`), CLI `simplepost analytics` commands and self-hosted server analytics endpoints.
- Bluesky clickable links, hashtags and resolvable mentions, with UTF-8 facet ranges on posts and thread replies. Unresolved mentions remain plain text.
- Bluesky external link cards for text posts without explicit media or quotes. Metadata and optional thumbnails use bounded public-only requests; failures fall back to the original clickable link.
- An [`n8n-nodes-simplepost` community node](https://github.com/simple-post/n8n-nodes-simplepost): create, get, list, and delete posts, list accounts, upload binary media, and trigger workflows on `post.published` and `post.failed` webhooks, with a provenance-enabled npm release workflow.

### Changed

- Assistants read posting slots in the saved publishing timezone. A `timeZone` sent by a model no longer moves a slot, and `get_schedule` without one uses the saved timezone instead of UTC. The web app saves the browser's timezone for accounts that have none, and the slot settings name the timezone and offer to align assistants with it.
- Posts to YouTube without a chosen visibility publish as Private, which is what the composer shows. Posts scheduled before this change stay public. The composer now has the visibility next to the schedule. SDK and CLI behavior is unchanged.
- Posts that include YouTube are no longer hidden from AI assistants, the REST API and the CLI. The calendar, `inspect_posts`, `show_post_preview`, the workspace app, team workspaces and the post endpoints show their text, media, time and status. YouTube links, errors and analytics are left out, and creating or changing a YouTube post still happens in the web app, which the tools link to.
- `list_accounts` and the analytics tools say in their text what they leave out: connected YouTube channels and platforms without analytics.
- MCP output schemas allow additional properties, so a client that keeps a tool's schema accepts fields added in a later release.
- Editing a saved post asks before unsaved changes are lost. A repeating post shows that it repeats, and one delete can remove all its scheduled repeats.
- On phones, posting slots are cards, and the week calendar starts at today.
- The Media page is translated into all supported languages.
- The workspace switcher shows the full workspace name in the header with its settings button beside it. The menu lists full names and roles, and is only for switching. On phones the settings link is in the menu.
- Plan pages and the trial-ended dialog use the same columns as the website's pricing, with every limit on its own row. The Subscription page is as wide as the rest of the app.
- The composer's account picker uses small tiles of one size, so more accounts fit in a row and the last row no longer stretches. The platform shows as the avatar's badge, and hovering a tile shows the platform and full account name.
- TikTok joins X, Bluesky and Pinterest in the platforms that Analytics covers by default. Accounts with an explicit platform list keep that list, and TikTok accounts connected earlier need to reconnect to share their metrics.
- Inbox finds activity on older posts sooner. Automatic checks alternate between the newest five posts and earlier posts from the last 30 days, except on X, where reads are billed. A manual check covers up to ten posts per account, or five on X, and reports what it found. X replies are read before quotes. `POST /api/v1/social/inbox/refresh` and `refresh_inbox` return `newItems` for manual checks.
- Sign-in and verification OTP emails now put the code after a colon in the subject, keep it as one contiguous digit run in HTML, pair it with the word “code”, and spell out the expiry without digits so Gmail is more likely to show a Copy code card.
- TikTok video uploads automatically retry transient failures before the final chunk is sent, with at most two restarts. Final-chunk uncertainty still requires reconciliation. Recovery logs include the failed chunk and HTTP status without credentials or signed URLs.
- Instagram's Paid Partnership label (`accountOptions[accountId].paidPartnership`, Facebook Login connections only) now applies to photos, carousels and Reels, not just single Reels. A carousel is labeled on its parent container. With placement `both`, the Reel carries the label and the Story is published without it; a Story-only placement still rejects the label.

### Fixed

- A video's own preview frame is no longer sent to YouTube as a custom thumbnail, which failed on channels without that permission.
- The composer names a disconnected account next to the submit button and offers to reconnect or remove it.
- Failed posts explain the reason in plain words, with the platform's own text under Technical details.
- Profile pictures of Instagram, Facebook and TikTok accounts load again after their links expire, also in shared previews.
- The time field accepts AM/PM where the app shows it.
- LinkedIn PDF posts and quotes escape the characters that LinkedIn’s Posts API reserves, such as parentheses, asterisks and underscores, so the text is sent as you typed it. Hashtags stay clickable.
- Billing shows that a plan ends with the current period after a customer cancels in the Stripe portal under flexible billing, and the cancellation is counted in the funnel.
- Telegram text posts without a `parseMode` send a literal `&`, `<` or `>` as typed instead of failing validation and blocking every selected network. Telegram's HTML tags still work, and an explicit `parseMode` is still checked strictly.
- Telegram posts to public channels and supergroups return a post link when the account was connected by its numeric chat ID.
- A team post publishes to its connected accounts when another account was disconnected, and reports only the disconnected one as failed.
- A guest's approval schedules a post that has a planned time, like a member's approval. A repeating post that a guest approved directly continues, and its next occurrence asks for a new decision.
- Failed team posts can be retried, reconnected, edited, moved back to draft or deleted. A retry skips accounts that already published.
- Resuming a category moves overdue posts to slots in the browser's timezone.
- Posts that are being sent show Publishing instead of Published, and their pages update without a reload.
- The composers warn when a quoted post is missing on a selected network.
- Review history names the guest who approved a post.

### Release notes

- Post analytics add database migrations (`20261121120000_post_analytics`, `20261209120000_post_analytics_x_read_reservations`). Analytics OAuth scopes are opt-in per platform (`OAUTH_ANALYTICS_SCOPES` / `SIMPLEPOST_ANALYTICS_SCOPES`) until the platforms approve them; existing users must reconnect to grant them. See `docs/post-analytics/platform-permissions.md`.
- These additions are pending an SDK minor release and deployment of hosted consumers. Marketing and public documentation must retain the current rich-text limitation until the hosted publishing path is verified. No package release or deployment is triggered by this change.

## CLI 1.5.0 - 2026-12-10

- Republishes CLI 2.0.0 as 1.5.0 with the same commands, YouTube restrictions, and SDK dependency.

## CLI 2.0.0 and SDK 1.6.0 - 2026-12-10

- The CLI rejects YouTube targets with `YOUTUBE_NOT_SUPPORTED`. Use the signed-in SimplePost dashboard for YouTube publishing.
- The CLI now requires SDK 1.6.0 or a compatible later 1.x version for post and account analytics.

## [1.4.0] - 2026-09-24

### Added

- Opt-in image fitting for incompatible image formats, dimensions, aspect ratios, and file sizes. Crop or add blurred padding before publishing; the SDK also exposes helpers for preparing and reviewing fitted images.
- CLI `--fit-images crop|blur` for local and hosted posts, with an interactive choice when image validation finds a fixable issue.

### Upgrade notes

- Upgrade both packages to 1.4.0. CLI 1.4.0 requires SDK `^1.4.0`. Image fitting is opt-in; see [image fitting](docs/image-fitting.md) for behavior and processing limits. Hosted fitting is separately gated by the Scheduler feature flag.

## [1.3.3] - 2026-09-09

### Fixed

- Shared pre-send validation across all eleven platforms checks actual media dimensions, aspect ratios, duration, frame rate, container and encoding, plus final text and platform options. Caller-supplied size, MIME and duration cannot bypass inspection.
- Instagram rejects unsupported image and carousel ratios before submission. TikTok single-chunk uploads declare the complete video size.
- Telegram validates HTML, Markdown and MarkdownV2 formatting and parsed text length. YouTube and Bluesky enforce UTF-8 byte limits; Pinterest and Forem validate final metadata and overrides.
- Publishing checks exposed account eligibility, permissions and quotas before sending. Known violations block publication; unavailable provider checks remain explicit warnings.
- Extra attachments and oversized derived titles are rejected rather than silently dropped or truncated. End-to-end regressions cover these validation boundaries and ensure invalid API submissions create no publishing attempts.
- CLI 1.3.3 requires SDK `^1.3.3` and inherits these fixes for local publishing. Hosted publishing uses the deployed scheduler validation.

### Upgrade notes

- Local video validation requires FFmpeg's `ffprobe` on PATH, or an absolute `FFPROBE_PATH`. Missing or failed inspection rejects the video before sending. Node.js 20+ remains supported; see [migration notes](docs/release/MIGRATIONS.md#133) and [validation coverage](sdk/VALIDATION.md).

## [1.3.2] - 2026-09-08

### Fixed

- SDK media validation inspects actual downloaded bytes, rejects inaccessible or invalid images before publishing, and explains Instagram's JPEG requirement without converting images. Downloads retain bounded sizes, timeouts, and SSRF protection.
- TikTok video uploads calculate chunk counts correctly. Photo preflight accepts hosts that support GET but reject HEAD; failures before submission are distinguishable from uncertain publishing outcomes.
- YouTube preserves caption-derived titles and conclusive upload-limit rejections. Custom-thumbnail failures return a warning with the successful video result, preventing retries from uploading duplicate videos. Unsupported playlist assignment is rejected before upload, and CLI authorization uses the approved scopes.
- Threads publishes complete, ordered carousels of up to twenty images or videos, including mixed media, and allows more time for media processing.
- Bluesky checks video eligibility before upload and reuses completed video-processing jobs when an upload was already processed.
- Pinterest video publishing handles upload registration, processing failures, and timeouts more reliably. Facebook video descriptions fall back to the post text.
- X validates weighted text lengths, including Japanese characters and URLs, and rejects ineligible long posts before publishing.
- CLI HTTP errors preserve actionable server validation messages, and CLI 1.3.2 requires SDK 1.3.2 or newer within 1.x.
- Scheduler and MCP fixes in the same source revision preserve OAuth continuations, expose trial allowances, stop futile credential-refresh polling, and improve validation and error diagnostics. Hosted availability depends on deployment.

## [1.3.1] - 2026-09-06

### Added

- Bluesky MP4 video publishing across the SDK, Scheduler, MCP, CLI, and HTTP APIs, including replies and quotes. Supports one video up to 300 MB and 10 minutes, OAuth and app passwords, streaming uploads, processing timeouts, and reuse of previously processed videos.
- Shared Bluesky video validation, duration metadata in MCP inputs, and video duration limits in API validation responses.

## [1.3.0] - 2026-09-05

### Added

- Telegram albums containing up to 10 photos and videos, including mixed media, captions, and reply support. The first album message is returned as the post ID.
- TikTok photo carousels, optional recommended music, photo titles and descriptions, cover selection, and uploads to the TikTok inbox for manual editing and publishing.
- CLI flags and interactive prompts for TikTok photo and privacy settings.
- Public SDK helpers for resolving remote media sizes and validating media across account targets.
- WebMCP access to the Scheduler Create Post workflow.

### Fixed

- CLI posts to hosted accounts now upload local files, forward platform settings, preserve media metadata and provider result messages, and correctly handle mixed local and hosted targets.
- SDK publishing preserves other destinations' results when one publisher cannot initialize, and merges environment defaults with explicit platform options.
- Remote media sizes are checked before publishing, with clearer validation for X cashtags and invalid Telegram bot destinations.
- Provider requests have bounded timeouts, and Instagram media processing stops after 10 minutes instead of polling indefinitely.
- TikTok photo staging preserves media while TikTok downloads it, and account settings are retained through Scheduler and MCP publishing.
- Scheduler publishing retries, quota enforcement, scheduled post mutations, and shared media cleanup are more durable.
- Scheduler startup resolves its CLIs from workspace dependencies.

## [1.2.1] - 2026-08-07

### Fixed

- `simplepost -v` and `simplepost --version` now both print only the CLI version number.

## [1.2.0] - 2026-08-07

### Added

- DEV/Forem article publishing across the SDK, CLI, HTTP API, Scheduler app, and examples, including drafts, tags, series, canonical URLs, organizations, and self-hosted instances.
- Cross-platform media-size validation, including optional byte-size metadata for URL-backed media.
- X account and subscription context in publishing errors, with clearer guidance when long posts require Premium access.

### Fixed

- Telegram media uploads now use multipart requests and enforce the correct upload limits for photos and videos.
- Threads preview links now use the current `threads.com` domain.
- Bluesky and YouTube validate resolved media sizes before attempting provider uploads.

## [1.1.0] - 2026-07-10

### Added

- One-time CLI authorization codes, expiring CLI tokens, remote CLI revocation,
  and configurable loopback callback ports.
- MCP OAuth token revocation and authorization-server revocation metadata.
- Direct S3/R2 uploads for both the Scheduler and self-hosted HTTP server.
- Streaming multipart uploads, media signature checks, bounded downloads, and
  storage-key ownership checks.
- Generated Scheduler and self-hosted server OpenAPI documents.
- Account and data deletion pages for the Scheduler, consumer website, and
  developer website.
- SDK compatibility, API versioning, and deployment migration policies.

### Changed

- Post and connected-account quota checks now run atomically with their writes.
- Duplicate account targets are normalized before validation, persistence, and
  dispatch across the SDK schemas, HTTP APIs, Scheduler, and MCP tools.
- CLI posts sent through the hosted Scheduler include an idempotency key.
- The SDK's exported validation surface now uses Zod 4 directly.
- The root `yarn test` command runs the SDK, Scheduler, and CLI test suites.
- CLI boolean options use `--flag` and `--no-flag` forms.
- The public npm registry is the documented install source for the SDK and CLI.
- ChatGPT onboarding now uses the working remote MCP connector flow.
- Legal and privacy copy now distinguishes the hosted service from the
  MIT-licensed self-hosted software.

### Security

- Better Auth, Axios, and form-data were upgraded past their OAuth replay,
  multipart injection, proxy-bypass SSRF, and resource-exhaustion advisory
  ranges.
- API-key authentication in the self-hosted server uses constant-time
  comparison.
- MCP media uploads stream temporary files into object storage instead of
  buffering the full file in memory.
- Media cleanup only deletes objects under the authenticated user's storage
  prefix.
- Stripe webhook subscription updates reconcile against the current Stripe
  object, including invoice payment lifecycle events, instead of writing
  potentially stale event payloads directly.
- Stripe webhook processing is replay-safe.
- Outbound webhooks and MCP media downloads reject private, loopback, metadata,
  and unsafe redirect targets.
- CLI bearer tokens no longer pass through browser URLs or browser history.
- Uploads enforce limits while streaming and reject content that does not match
  its declared supported media type.
- Browser sessions, rather than bearer credentials, are required to approve new
  CLI and MCP credentials.

## [1.0.0] - 2026-07-02

### Added

- First stable release of `@simple-post/sdk` and `@simple-post/cli`.
- Unified posting support for X, Telegram, YouTube, Instagram, Facebook,
  TikTok, Bluesky, Threads, LinkedIn, and Pinterest.
- Self-hosted HTTP server, Scheduler application, and remote MCP server.
- Public MIT-licensed source, examples, platform guides, and release tooling.

[Unreleased]: https://github.com/simple-post/core/compare/sdk-v1.3.0...HEAD
[1.3.0]: https://github.com/simple-post/core/compare/sdk-v1.2.0...sdk-v1.3.0
[1.2.1]: https://github.com/simple-post/core/compare/cli-v1.2.0...cli-v1.2.1
[1.2.0]: https://github.com/simple-post/core/compare/sdk-v1.1.0...sdk-v1.2.0
[1.1.0]: https://github.com/simple-post/core/compare/sdk-v1.0.0...sdk-v1.1.0
[1.0.0]: https://github.com/simple-post/core/tree/sdk-v1.0.0
