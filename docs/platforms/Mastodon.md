# Mastodon

SimplePost talks directly to your Mastodon home server. Use Mastodon 4.0 or later with a public HTTPS origin such as `https://mastodon.social`. Native quotes require 4.5 or later. No third-party posting service or developer keys for SimplePost are required.

## Connect your account

1. On your **own** server, open **Preferences → Development → New application** (`/settings/applications`).
2. Name the application and grant `read:accounts`, `read:statuses`, `write:statuses`, `write:media` and `write:favourites`. Save it and copy **Your access token**. See [Mastodon's scope reference](https://docs.joinmastodon.org/api/oauth-scopes/).
3. In SimplePost, open **Accounts → Mastodon**. Enter the same server's origin and the token. Check the hostname before connecting. SimplePost verifies the account with [verify_credentials](https://docs.joinmastodon.org/methods/accounts/#verify_credentials). Account IDs are scoped to that server.
4. To revoke access, remove the application on your home server. To replace a token, reconnect in SimplePost.

For self-hosted deployments using a provider allowlist, include `mastodon` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS`. The client accepts public HTTPS hostnames on port 443 and rejects private network destinations and redirects. Tokens belong only in the account connection form or your own secret store. Keep them out of post options, prompts and shell history.

## Publish

Use the composer to post now, schedule a post or save a draft. Choose **Public**, **Unlisted** or **Followers only**. Leaving visibility unset uses the account default. The content warning is optional and attachments can be marked sensitive.

- Each status can contain up to 500 characters including the warning. SimplePost counts links as 23 characters during offline validation.
- Attach up to four images (16 MiB per image) or one video (99 MiB). A GIF must be the only attachment. SimplePost waits for [media processing](https://docs.joinmastodon.org/methods/media/) before publishing.
- Stricter [server limits](https://docs.joinmastodon.org/entities/Instance/) also apply. The selected server decides which formats and audiences are allowed.
- Threads use native replies. Boosts and quotes use a status ID **on the connected server**. Keep IDs as strings. Quote approval depends on the original author's settings. See [Mastodon's status API](https://docs.joinmastodon.org/methods/statuses/).

### CLI

For local publishing, provide the token at the secret prompt. For automation, store `MASTODON_INSTANCE_URL` and `MASTODON_ACCESS_TOKEN` in the runtime environment before using the non-interactive connection flow.

```sh
simplepost account add mastodon --instance-url https://mastodon.social --alias main
simplepost post --account mastodon:main --text "The new trailer is live" \
  --mastodon-visibility unlisted --mastodon-spoiler-text "Season finale spoilers" \
  --mastodon-sensitive
```

For hosted publishing, use `--app-account-id ACCOUNT_ID` in place of `--account mastodon:main`.

### Hosted API and MCP

Use the ID of your connected **SimplePost** account. This example saves a draft with `POST /api/v1/posts`. For MCP, obtain the account ID with `list_accounts`, then use `validate_post`, `preview_post` and `create_post` with the same account options.

```json
{
  "message": "The new trailer is live",
  "accountIds": ["ACCOUNT_ID"],
  "postingMode": "draft",
  "accountOptions": {
    "ACCOUNT_ID": {
      "visibility": "unlisted",
      "spoilerText": "Season finale spoilers",
      "sensitive": true
    }
  }
}
```

### SDK and standalone server

The SDK accepts the same environment variables or an explicit `options.mastodon.credentials` object with `instanceUrl` and `accessToken`. For the [standalone HTTP server](../http-server/README.md), use that credentials object in the configured account entry and set its platform to `mastodon`.

```ts
import { post } from "@simple-post/sdk";

const results = await post({
  platforms: ["mastodon"],
  content: { text: "Hello from SimplePost" },
  options: { mastodon: { visibility: "private" } },
});
console.log(results.get("mastodon"));
```

## Analytics and Inbox

[Analytics](../post-analytics/README.md) shows favourites as likes, replies as comments, boosts as shares and quotes where available. Account analytics includes followers, following and status count. Counts reflect the home server's view of the federation. The [status resource](https://docs.joinmastodon.org/entities/Status/) does not report impressions or reach.

[Inbox](../scheduler-app/social-inbox.md) reads visible descendants of SimplePost posts (up to 4,096 per conversation) and quotes on supported servers. It excludes direct messages. Replying mentions the author and preserves the narrower audience of the original post and incoming item. Liking an item favourites the status.

Hosted Analytics and Inbox require their respective account and platform grants. On a connected CLI, replace `ITEM` with a SimplePost inbox item ID and `KEY` with a unique reply key.

```sh
simplepost analytics --platform mastodon
simplepost inbox refresh --platform mastodon
simplepost inbox list --platform mastodon
simplepost inbox reply ITEM --text "Thanks!" --idempotency-key KEY
simplepost inbox like ITEM
```

Use the hosted REST analytics and social endpoints with the `mastodon` platform filter. MCP supports `get_analytics_summary`, `list_post_analytics`, `get_post_analytics`, `get_account_analytics`, `refresh_inbox`, `list_inbox_items`, `reply_to_inbox_item` and `like_inbox_item`. After a [rate limit](https://docs.joinmastodon.org/api/rate-limits/), wait before refreshing. If delivery is uncertain, check the native conversation before sending again.
