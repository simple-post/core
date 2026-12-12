# PeerTube

SimplePost talks directly to a public HTTPS PeerTube instance. Each connection targets one local channel owned by the authenticated user. **Every upload starts private.** Public and unlisted videos require an explicit visibility choice.

## Connect a channel

1. Confirm the server hostname and the channel handle in PeerTube. For `@studio@video.example`, use `https://video.example` and `studio`. Use the server where you log in and manage that channel. IP addresses, private networks, paths and redirects are blocked.
2. Follow the [PeerTube REST quick start](https://docs.joinpeertube.org/api/rest-getting-started) to create a dedicated [session](https://docs.joinpeertube.org/api-rest-reference/api/session.html) directly on your server. Get the local client credentials from `GET /api/v1/oauth-clients/local` and submit the password grant to `POST /api/v1/users/token`. If required, use the `x-peertube-otp` header for the one-time code. Keep the password and one-time code on the PeerTube side.
3. In SimplePost, select the workspace, open Accounts, choose PeerTube, and enter the server URL, handle and fresh `refresh_token`. This credential grants access to the entire PeerTube account. Verify the destination carefully. Use a dedicated session per connection and never share it with another client.
4. SimplePost exchanges the refresh token immediately and verifies the channel against [My User](https://docs.joinpeertube.org/api-rest-reference/api/my-user.html). The scheduler and local CLI save and rotate both tokens. If setup is interrupted, the original token may already be consumed. Get a fresh session to connect again after failure, expiry or revocation.

For self-hosted Scheduler, include `peertube` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS` before building. Enable `POST_ANALYTICS` and `SOCIAL_INBOX` for eligible workspaces. The authenticated web form posts JSON containing `instanceUrl`, `channelName` and `refreshToken` to `/api/connect/peertube`.

## Publish

Upload one video. The title must be 3–120 characters and defaults to the media title or “Untitled video”. The optional description must be 3–10,000 characters and defaults to the media description or post message. PeerTube generates the cover. Local inspection uses FFprobe.

```sh
simplepost account add peertube --instance-url https://video.example --peertube-channel studio --alias studio
simplepost post --account peertube:studio --video ./demo.mp4 --text "A first look" --peertube-title "Demo" --peertube-privacy-status private
simplepost analytics post --account peertube:studio --post-id VIDEO_UUID
```

The local CLI prompts for the refresh token. Non-interactive setup reads `PEERTUBE_REFRESH_TOKEN`, `PEERTUBE_INSTANCE_URL` and `PEERTUBE_CHANNEL_NAME` from the process environment. The destination must match any supplied flags. With Scheduler, use `simplepost connect` and replace `--account peertube:studio` with `--app-account-id ACCOUNT_ID`.

In the web composer choose the title, description and privacy on the channel's card. Scheduler's `POST /api/v1/posts` and the MCP tools `validate_post` and `create_post` accept the same account options. Use `list_accounts` to find the connected SimplePost account ID.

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

Use `private`, `unlisted` or `public`. Anyone with an unlisted link can watch. Save drafts and schedule delivery in SimplePost. The [video API](https://docs.joinpeertube.org/api-rest-reference/api/video.html) receives one multipart upload. Before widening visibility, SimplePost checks the returned video UUID, numeric ID, local channel and initial privacy. A second read confirms the requested visibility. Server quotas, policy, upload timeouts and asynchronous transcoding can affect availability. Check the channel and visibility after a timeout or ambiguous result before retrying.

## Analytics and Inbox

Post analytics report views, likes, comments and provider-specific dislikes when returned. [Channel statistics](https://docs.joinpeertube.org/api-rest-reference/api/video-channels.html) include followers, video count and total views when available. SimplePost looks through at most 1,000 channels for the selected channel ID. Use `get_post_analytics` and `get_account_analytics` in MCP or Scheduler's `GET /api/v1/posts/{id}/analytics` and `GET /api/v1/analytics/accounts`.

Inbox uses the authenticated owner's paginated comment feed and the [video comments API](https://docs.joinpeertube.org/api-rest-reference/api/video-comments.html) to read threads and send text replies. Deleted and held comments are excluded. Comment likes, private messages and moderation actions are unavailable. Older servers without the owner's feed may lack Inbox support. The integration targets the [PeerTube 9 REST API](https://docs.joinpeertube.org/api-rest-reference/api.html).

```sh
simplepost inbox refresh --platform peertube
simplepost inbox list --platform peertube
simplepost inbox reply ITEM_ID --text "Thank you!" --idempotency-key UNIQUE_REPLY_KEY
```

These CLI commands use Scheduler. Equivalent calls are `POST /api/v1/social/inbox/refresh`, `GET /api/v1/social/inbox?platform=peertube` and `POST /api/v1/social/items/{id}/reply`. MCP provides `refresh_inbox`, `list_inbox_items` and `reply_to_inbox_item`. Check the thread before retrying an uncertain reply.

## SDK and standalone API

Use `options.peertube` for the title, description and privacy. Prepare remote media with `prepareMedia`. Set `credentials` on that object or on the standalone API account using the following shape. The numeric IDs come from `GET /api/v1/users/me`.

```json
{
  "instanceUrl": "https://video.example",
  "accessToken": "ACCESS_TOKEN",
  "channelName": "studio",
  "channelId": 8,
  "accountId": 7
}
```

The SDK also accepts `PEERTUBE_INSTANCE_URL`, `PEERTUBE_ACCESS_TOKEN`, `PEERTUBE_CHANNEL_NAME` and `PEERTUBE_CHANNEL_ID`. These static access tokens expire. Supply fresh credentials or use `connectPeerTube` and `refreshPeerTube` in your application, persist rotated tokens securely, and serialize refreshes. The standalone service exposes `POST /api/v1/inbox/list` and `POST /api/v1/inbox/reply`. Pass the configured account ID and video UUID as `accountId` and `postId`. For replies, include the same cursor and limit with the returned `itemId` and your `text`.
