# Matrix

Connect a dedicated Matrix user to a **public, unencrypted** community room. SimplePost uses the homeserver's [Matrix Client-Server API](https://spec.matrix.org/latest/client-server-api/) directly. A room with invite-only access or encryption is rejected. Use a separate account joined only to the intended rooms. Its access token may carry all the account's permissions.

## Connect

1. Join the room as your publishing user. Confirm it may send messages, upload media and react. Copy the internal room ID beginning with `!` from room settings. A public alias beginning with `#` is different.
2. Obtain an access token for that account from your homeserver or client. Keep the token secret. Logging out the corresponding session can invalidate it.
3. In **Accounts → Matrix**, enter the actual client API origin (for example `https://matrix.org`), room ID and token. SimplePost accepts a public HTTPS origin on the standard port. Redirects and private network destinations are blocked. The connector checks the identity, membership, join rules and encryption state.
4. For self-hosted deployments include `matrix` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS`. Grant analytics and Inbox to the appropriate accounts. Reconnect to replace an expired or revoked token.

## Publish and schedule

Send text of up to 12,000 characters, or one image or video with an optional caption. The integration limits individual files to 50 MiB, and the homeserver may have a smaller limit. A failed send after an upload can leave an unused file on the server. Check the room after an interrupted request before retrying.

```sh
simplepost account add matrix --instance-url https://matrix.org --room-id '!room:matrix.org' --alias news
simplepost post --account matrix:news --text "Community update"
simplepost analytics post --account matrix:news --post-id '$EVENT_ID'
```

Enter the token at the local CLI prompt. For automation, store `MATRIX_ACCESS_TOKEN`, `MATRIX_INSTANCE_URL` and `MATRIX_ROOM_ID` securely. SDK and standalone credentials are `{ instanceUrl, roomId, accessToken }`. Set `userId` as well to pin the sender. Web and CLI connections record it automatically.

For hosted use, select the connected account in the web composer or supply its SimplePost ID with `--app-account-id`. The following draft works with `POST /api/v1/posts` and the MCP `create_post` tool.

```json
{"accountIds":["ACCOUNT_ID"],"message":"Community update","postingMode":"draft"}
```

## Analytics and Inbox

Post analytics use the Matrix event ID. The thread count comes from the homeserver's aggregated thread data when available. Thumbs-up reactions count distinct senders, omitting the count if more than five pages are needed. The account metric maps joined room members to followers. No individual read receipts are tracked.

Inbox reads native [thread messages](https://spec.matrix.org/latest/client-server-api/#threading) on the connected user's tracked posts. Unrelated chat, ordinary timeline replies, encrypted messages and DMs are excluded. Responses stay in the original thread and reference the selected message. A like sends a thumbs-up annotation. SimplePost checks room privacy, thread membership and [permission to send each type of event](https://spec.matrix.org/latest/client-server-api/#mroompower_levels) before acting. A read-only member can still review existing threads and analytics.

Use `simplepost inbox refresh --platform matrix` and `simplepost inbox list --platform matrix` on a connected CLI. For MCP use `list_accounts`, `validate_post`, `get_post_analytics`, `get_account_analytics`, `refresh_inbox`, `list_inbox_items`, `reply_to_inbox_item` and `like_inbox_item`. The REST equivalents appear in the [analytics](../post-analytics/README.md), [hosted Inbox](../scheduler-app/social-inbox.md) and [standalone Inbox](../standalone-inbox.md) guides.
