# @simple-post/sdk

[Automatic image fitting: crop or blurred padding](../docs/image-fitting.md).

Post to all social platforms with one TypeScript library: X, Telegram, YouTube, Instagram, Facebook, TikTok, Bluesky, Threads, LinkedIn, Pinterest, [Mastodon](../docs/platforms/Mastodon.md), [Misskey](../docs/platforms/Misskey.md), DEV/Forem, and [Nostr](../docs/platforms/Nostr.md).

```bash
npm install @simple-post/sdk
```

## Quick start

Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` (for example `@mychannel`), then give the bot permission to post in that chat. The chat ID is passed explicitly. [Telegram setup](https://docs.simplepost.social/telegram).

```typescript title="telegram-quickstart.ts"
import { post } from "@simple-post/sdk";

const botToken = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;
if (!botToken || !chatId) throw new Error("Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID");

const results = await post({
  content: { text: "Hello from SimplePost" },
  platforms: ["telegram"],
  options: { telegram: { chatId, credentials: { botToken } } },
});

const result = results.get("telegram");
console.log(result);
```

`post()` returns a `Map` with a result per platform, including the post ID or a typed error when posting failed.

### Instagram and Facebook video Stories

With one video attachment, set `options.instagram.placement` or
`options.facebook.placement` to `"post"` (Instagram Reel or Facebook Page video),
`"story"`, or `"both"`. The default is `"post"`. A Story uses the video
without the post caption. Instagram Story publishing requires an eligible
account. Facebook Page Stories require a Page token with Story publishing
permissions.

For the Scheduler and self-hosted HTTP APIs, and for the MCP
`validate_post`, `preview_post`, and `create_post` tools, put the same option
under the connected account ID:

```json
{
  "accountIds": ["instagram-account-id", "facebook-page-id"],
  "accountOptions": {
    "instagram-account-id": { "placement": "both" },
    "facebook-page-id": { "placement": "story" }
  }
}
```

The SDK and HTTP/MCP responses include `placementResults` for individual
publish outcomes. In the Scheduler, edit and retry the original failed post
to reuse a completed placement. Use SimplePost scheduling for Facebook Stories.

To add commentary while quoting an existing post, use `quote()`. X, Bluesky,
Threads, Mastodon (4.5+), Misskey and LinkedIn receive native quotes. Other platforms publish the new
content as an ordinary post. LinkedIn commentary reshares cannot attach new
media, so quote media is omitted on LinkedIn while remaining available to the
other selected platforms.

```typescript
import { quote } from "@simple-post/sdk";

await quote({
  content: { text: "My take on this" },
  targets: {
    x: { postId: "x-post-id" },
    bluesky: {
      postId: "at://did:plc:source/app.bsky.feed.post/key",
      uri: "at://did:plc:source/app.bsky.feed.post/key",
      cid: "bluesky-record-cid",
    },
  },
  platforms: ["x", "bluesky"],
});
```

Use `target` instead when every selected platform shares one target. A
platform omitted from `targets` receives an ordinary post.

Credentials are provided per platform via environment variables or explicitly through `options.<platform>.credentials`. See the [platform guides](https://docs.simplepost.social/platforms) for how to obtain them.

## Highlights

- One `Post` payload for every platform, validated with Zod schemas
- Media from local paths or URLs, with per-platform requirements checked up front
- Native reposts via `repost()` on platforms that support them
- Native quotes with automatic ordinary-post fallback on unsupported platforms
- Typed results and errors — no exceptions for expected posting failures
- Post and account analytics (`getPostAnalytics`, `getAccountAnalytics`) mapped onto one model: views, reach, likes, comments, shares, quotes, saves, clicks, profile visits, follows and watch time
- Subpath exports for lightweight use: `@simple-post/sdk/validation`, `@simple-post/sdk/media-types`, `@simple-post/sdk/platform-names`, `@simple-post/sdk/analytics`

## Analytics

```ts
import { getPostAnalytics, getAccountAnalytics } from "@simple-post/sdk";

const { results } = await getPostAnalytics({
  platform: "x",
  targets: [{ postId: "1790000000000000000" }],
  options: { x: { credentials: { accessToken: process.env.X_ACCESS_TOKEN! } } },
});
// results[0].status === "ok" → results[0].metrics.views, .likes, .comments, …
const account = await getAccountAnalytics({ platform: "x", options: { x: { credentials: { accessToken } } } });
```

Every target gets a `status` (`ok`, `not_found`, `missing_permission`, `rate_limited`, …); metrics a platform does not report are absent rather than `0`, and native metrics are kept in `platformMetrics`. `PLATFORM_ANALYTICS_CAPABILITIES` lists what each platform supports. Pass `signal` (an `AbortSignal`) to cancel a read: no further request starts and requests in flight are cancelled. Several platforms need extra OAuth permissions — see the [permissions guide](https://github.com/simple-post/core/blob/main/docs/post-analytics/platform-permissions.md).

## Not managing raw credentials?

The same engine powers the rest of SimplePost — the [Scheduler app](https://app.simplepost.social), the [CLI](https://www.npmjs.com/package/@simple-post/cli), an HTTP API server, and an MCP server for AI clients. Pick the layer that fits at [github.com/simple-post/core](https://github.com/simple-post/core).

## Documentation

Read the [SDK guide](https://docs.simplepost.social/sdk), [platform limits](https://docs.simplepost.social/platform-matrix), and [published versus hosted behavior](https://docs.simplepost.social/release-policy#published-packages-and-hosted-features). The docs check examples against published SDK 1.3.3; the main branch can contain later changes.

For upgrade guarantees and release changes, see the [SDK compatibility policy](https://github.com/simple-post/core/blob/main/docs/release/SDK_COMPATIBILITY.md), [migration notes](https://github.com/simple-post/core/blob/main/docs/release/MIGRATIONS.md), and repository [changelog](https://github.com/simple-post/core/blob/main/CHANGELOG.md).

## License

MIT

## TikTok photos and music

TikTok supports 1–35 photos, optional recommended music (`autoAddMusic`), and upload-to-inbox mode (`publishMode: "draft"`) for manual music selection and publishing. The SDK supports these options; hosted interfaces add their own permissions, upload limits, and consent flows. See [TikTok requirements and examples](https://docs.simplepost.social/tiktok).

## TikTok video upload recovery

Video uploads automatically restart from byte zero after transient failures before the final chunk is sent, or after TikTok explicitly discards the upload session (HTTP 403/404). Recovery allows at most two restarts, after 1 and 3 seconds, and applies to both Direct Post and inbox uploads. Each new initialization still passes through `beforeUploadInit` when configured. Other non-final HTTP errors stop without automatic retries.

Direct Post starts publishing when the final chunk arrives; there is no separate publish request afterward. Timeouts and server errors on the final chunk (including single-chunk uploads) remain uncertain and require reconciliation before resubmission. Initialization and status-query failures do not trigger this upload recovery.

## Bluesky video

Bluesky supports one MP4 video per post (300 MB, 10 minutes), including replies and quotes, with OAuth or app-password credentials. The SDK uploads and waits for processing before creating the post. Hosted interfaces impose additional [upload limits](https://docs.simplepost.social/publishing#upload-limits), including 50 MiB per file in the web app. See [Bluesky requirements and examples](https://docs.simplepost.social/bluesky).

## Validation runtime

Video publishing requires FFmpeg (`ffprobe` on PATH, or `FFPROBE_PATH`). The provided Docker images include it. See [publishing validation](VALIDATION.md) for shared checks, actionable errors, and provider-side limitations.

For local video publishing, install FFmpeg (`ffprobe` on PATH), or set an absolute `FFPROBE_PATH`. Video inspection failures block publishing before upload. See the [validation coverage and runtime requirements](https://github.com/simple-post/core/blob/main/sdk/VALIDATION.md).
