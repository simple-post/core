# Misskey

SimplePost connects directly to your Misskey server over HTTPS. Notes, uploads, replies and reactions stay on the native API. No additional posting service is required.

## Connect

1. On your own Misskey server, go to **Settings → API** (`/settings/api`) and create an [access token](https://misskey-hub.net/en/docs/for-developers/api/token/). Grant `read:account` to verify your profile and read audience counts, `write:notes` for notes and replies, `write:drive` for uploads and `write:reactions` for likes.
2. In SimplePost, open **Accounts → Misskey**. Enter the origin of the same server, for example `https://misskey.io`, and your token. Check the hostname before connecting. SimplePost verifies the account with [the authenticated profile endpoint](https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/server/api/endpoints/i.ts).
3. Revoke a token on your home server. Reconnect in SimplePost to replace it. Keep tokens out of prompts and post options in hosted clients.

Only public HTTPS origins on port 443 are accepted. The client rejects private network addresses and redirects. A self-hosted scheduler using a provider allowlist must include `misskey` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS`.

## Post a note

The web composer supports drafts, scheduling, immediate publishing, threads, Renotes and quotes. Threads use native replies. For a quote, use the same connected account as the original delivery. A note ID can describe an entirely different post on another server.

**The default audience is public.** Use `home` to keep a note off the public timelines or `followers` to limit who can see it. Home notes remain publicly accessible. Choose `localOnly: true` to prevent federation to other servers. Specified-recipient notes are excluded.

SimplePost allows 3,000 characters per note, a separate 100-character content warning and up to 16 attachments. Images are capped at 16 MiB each and videos at 100 MiB. Captions become Drive file descriptions, up to 512 characters. Instance limits and available Drive space also apply. SimplePost uploads new files to preserve alt text and sensitivity settings. If publishing fails after an upload, the file can remain in Drive. See the [note API](https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/server/api/endpoints/notes/create.ts), [Drive API](https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/server/api/endpoints/drive/files/create.ts) and [server constants](https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/const.ts).

### CLI

Use the secret prompt for a local connection. In non-interactive environments set `MISSKEY_INSTANCE_URL` and `MISSKEY_ACCESS_TOKEN` in the secret store. For a hosted account, replace `--account misskey:main` with `--app-account-id ACCOUNT_ID`.

```sh
simplepost account add misskey --instance-url https://misskey.io --alias main
simplepost post --account misskey:main --text "Discussion of the season finale" \
  --misskey-visibility followers --misskey-local-only \
  --misskey-spoiler-text "Spoilers" --misskey-sensitive
```

### Hosted REST and MCP

Use your SimplePost account ID in `POST /api/v1/posts`. The example saves a draft. In MCP, get the account ID with `list_accounts`, then use `validate_post`, `preview_post` and `create_post`.

```json
{
  "accountIds": ["ACCOUNT_ID"],
  "message": "Discussion of the season finale",
  "postingMode": "draft",
  "accountOptions": {
    "ACCOUNT_ID": {
      "visibility": "followers",
      "localOnly": true,
      "spoilerText": "Spoilers",
      "sensitive": true
    }
  }
}
```

### SDK and standalone HTTP

The SDK reads the CLI environment variables or accepts `options.misskey.credentials` with `instanceUrl` and `accessToken`.

```ts
import { post } from "@simple-post/sdk";

const results = await post({
  platforms: ["misskey"],
  content: { text: "Hello from SimplePost" },
  options: { misskey: { visibility: "home", localOnly: true } },
});
console.log(results.get("misskey"));
```

For the [standalone server](../http-server/README.md), configure a `misskey` account with the same credentials object in `SIMPLE_POST_ACCOUNTS_FILE`. Read native post analytics with `POST /api/v1/analytics/posts` and account data with `GET /api/v1/analytics/accounts`. For direct replies, use `POST /api/v1/inbox/list` with `accountId` and the native `postId`. Send the same page parameters plus `itemId` to `POST /api/v1/inbox/like`, or include `text` for `POST /api/v1/inbox/reply`. The server retrieves the item again before acting.

## Analytics and Inbox

[Analytics](../post-analytics/README.md) counts all emoji reactions as likes, direct replies as comments and Renotes as shares. Followers, following and note counts come from your profile. Counts reflect your server's view of the federation. The [note schema](https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/models/json-schema/note.ts) does not report reach or views.

[Inbox](../scheduler-app/social-inbox.md) shows [direct replies](https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/server/api/endpoints/notes/replies.ts) and [quoted Renotes](https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/server/api/endpoints/notes/renotes.ts) visible on your home server. Replying keeps the more restrictive audience and local-only settings of the original and the incoming note. Liking sends a [heart reaction](https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/server/api/endpoints/notes/reactions/create.ts) and preserves an existing reaction. Check the native note before retrying an uncertain write.

Hosted clients require the respective Analytics and Inbox grants. Use the `misskey` platform filter with the scheduler API or a connected CLI. Replace `ITEM` with the hosted inbox item ID and `KEY` with a unique reply key.

```sh
simplepost analytics --platform misskey
simplepost inbox refresh --platform misskey
simplepost inbox list --platform misskey
simplepost inbox reply ITEM --text "Thank you!" --idempotency-key KEY
simplepost inbox like ITEM
```

MCP exposes `get_analytics_summary`, `list_post_analytics`, `get_post_analytics`, `get_account_analytics`, `refresh_inbox`, `list_inbox_items`, `reply_to_inbox_item` and `like_inbox_item`.
