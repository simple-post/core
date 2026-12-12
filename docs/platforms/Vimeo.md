# Vimeo

SimplePost connects to the Vimeo API directly. One post uploads one video to the connected user's library. **Uploads default to private.** Vimeo generates the cover and transcodes the video after upload.

## Connect an account

For the web app, hosted CLI, REST API and MCP, connect Vimeo from Accounts. Choose the appropriate workspace before connecting. For self-hosted Scheduler deployments:

1. Create a [Vimeo app](https://developer.vimeo.com/apps) that allows users to authorize their accounts. Register `https://<app-host>/api/connect/callback/vimeo` as a redirect URI.
2. Check [API upload access](https://help.vimeo.com/hc/en-us/articles/12427803706001-How-to-request-API-upload-access). Free accounts need approval. Vimeo storage and privacy limits apply.
3. Set `VIMEO_CLIENT_ID` and `VIMEO_CLIENT_SECRET` on the server and include `vimeo` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS` before building. Use the existing `POST_ANALYTICS` and `SOCIAL_INBOX` feature grants. Include `vimeo` if overriding `SOCIAL_INBOX_OAUTH_PLATFORMS`.
4. The [OAuth flow](https://developer.vimeo.com/api/authentication) requests `public private upload edit` plus `interact` for Inbox. Reconnect after enabling Inbox or revoking a token.

For your own local CLI or SDK account, generate an [authenticated personal access token](https://help.vimeo.com/hc/en-us/articles/12427789081745-How-to-generate-a-personal-access-token) with those five scopes. Enter it at the CLI password prompt or set `VIMEO_ACCESS_TOKEN` in the process environment. The SDK and standalone API use the credential object `{ accessToken }`. The Vimeo account and video IDs are decimal strings.

## Publish and measure

Local video validation uses the existing FFprobe dependency. Use a single video file or URL. `--text` supplies the description. An explicit video title overrides the file's title metadata, with a fallback of “Untitled video”.

```sh
simplepost account add vimeo --alias studio
simplepost post --account vimeo:studio --video ./demo.mp4 --text "A first look" --vimeo-title "Demo" --vimeo-privacy-status private
simplepost analytics post --account vimeo:studio --post-id VIDEO_ID
```

With a Scheduler account, use `simplepost connect` and replace `--account vimeo:studio` with `--app-account-id ACCOUNT_ID`. In the web composer, use the Vimeo card to set the title, description and privacy. The API accepts the same settings on `POST /api/v1/posts`. For example, replace the ID and media values with your own.

```json
{
  "accountIds": ["ACCOUNT_ID"],
  "postingMode": "now",
  "message": "A first look",
  "accountOptions": { "ACCOUNT_ID": { "title": "Demo", "privacyStatus": "private" } },
  "media": [
    { "id": "clip", "type": "video", "url": "https://example.com/demo.mp4", "filename": "demo.mp4", "size": 1536000 }
  ]
}
```

With MCP, use `list_accounts`, `validate_post` and `create_post`. Supply the same `accountOptions` keyed by SimplePost account ID. Video visibility can be `private`, `public` or `unlisted` on an eligible plan. The optional `description` overrides the post message. SDK clients set these fields on `options.vimeo`. Prepare remote media with `prepareMedia` before publishing.

The [resumable upload](https://developer.vimeo.com/api/upload/videos) verifies privacy before sending video bytes. File data goes only to HTTPS Vimeo TUS endpoints, without a bearer token. A dropped transfer resumes from the confirmed byte offset during the same attempt. An uncertain outcome requires checking the library before retrying. A successful transfer can still be processing or fail transcoding.

[Video analytics](https://developer.vimeo.com/api/reference/videos) map plays to views and include likes and comments. Missing plays stay absent. [Account metrics](https://developer.vimeo.com/api/reference/users) include follower, following and video totals. Use `get_post_analytics` and `get_account_analytics` in MCP or the Scheduler routes `GET /api/v1/posts/{id}/analytics` and `GET /api/v1/analytics/accounts`.

## Inbox

Inbox reads [comments and replies](https://developer.vimeo.com/api/reference/comments) on tracked videos and writes text replies to the original thread when permitted. Review-page annotations, likes and private messages are outside this integration. The Scheduler limits requests per refresh, so large discussions can span several refreshes.

```sh
simplepost inbox refresh --platform vimeo
simplepost inbox list --platform vimeo
simplepost inbox reply ITEM_ID --text "Thank you!" --idempotency-key UNIQUE_REPLY_KEY
```

Use Scheduler's `POST /api/v1/social/inbox/refresh`, `GET /api/v1/social/inbox?platform=vimeo` and `POST /api/v1/social/items/{id}/reply`, or MCP's `refresh_inbox`, `list_inbox_items` and `reply_to_inbox_item`. Reuse the same idempotency key after interruptions. If delivery is uncertain, check the thread before resending.
