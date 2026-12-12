# Slack

Connect one SimplePost account per Slack channel. The app posts as a bot, so teammates can recognize scheduled announcements and reply in a thread. For example, schedule a release summary with a demo video in `#releases`, add a migration note in the thread, then answer questions in Inbox.

## Register a Slack app

Start with an internal test workspace. Slack permits unlisted distribution for pilots and [directs commercially distributed apps to get Slack Marketplace approval](https://docs.slack.dev/distribution/). Some workspaces require an administrator to approve installations. Confirm approval and the workspaces you intend to support before enabling Slack broadly.

1. In [Your Apps](https://api.slack.com/apps), choose **Create New App → From a manifest**. Pick a workspace. In the YAML below, substitute the Scheduler's public HTTPS origin for `https://app.simplepost.social`. Register this exact callback under **OAuth & Permissions → Redirect URLs**. Each deployment needs a matching URL.
2. Keep the bot scopes below for the full integration. The Scheduler adds the two history scopes and `reactions:write` for Inbox. If Inbox is disabled for this app, remove those three scopes from the manifest. No user scopes, socket connection, event subscriptions, signing secret, incoming webhook or `chat:write.public` permission are needed.
3. In **Basic Information → App Credentials**, copy the Client ID and Client Secret into the Scheduler's server-side secret store as `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`. Set `NEXT_PUBLIC_APP_URL` to the same origin. Add `slack` to `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS` before rebuilding. If you override `SOCIAL_INBOX_OAUTH_PLATFORMS`, include `slack` for Inbox.
4. Grant Analytics and Social inbox individually under **Admin → Platform access**. Reconnect after adding scopes. Use Slack's workspace-level [OAuth v2 installation](https://docs.slack.dev/authentication/installing-with-oauth/) with a non-rotating bot token. The connector rejects org-wide installs, user tokens and expiring token rotation. Do not turn rotation on for this app.
5. For a test with another organization, follow Slack's [distribution checklist](https://docs.slack.dev/distribution/) under **Manage Distribution**. Enable distribution only after your redirect URLs, permissions and privacy disclosures are ready.

```yaml
display_information:
  name: SimplePost
features:
  bot_user:
    display_name: SimplePost
    always_online: false
oauth_config:
  redirect_urls:
    - https://app.simplepost.social/api/connect/callback/slack
  scopes:
    bot:
      - channels:read
      - groups:read
      - chat:write
      - files:read
      - files:write
      - reactions:read
      - channels:history
      - groups:history
      - reactions:write
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

## Connect and choose channels

Open **Accounts → Slack**, authorize the workspace, then invite the app to each intended channel with `/invite @SimplePost`. Refresh the picker and check each channel to connect it. The picker expires after 15 minutes. You can connect multiple channels on one installation. Each saved account targets the exact workspace, channel, bot and public/private status.

The picker shows only active [channels the installer and bot both belong to](https://docs.slack.dev/reference/methods/users.conversations/). Shared channels including Slack Connect, direct messages, group DMs and archived channels are excluded. The bot and installer need to stay members. If privacy changes, stop and review scheduled content before connecting the new destination. **People with access to the SimplePost workspace may see scheduled content, and authorized Inbox users can see replies from private channels.** Review workspace access first.

A workspace bot token can cover several channels. Disconnecting one SimplePost account removes its use here. To revoke Slack access for the entire installation, uninstall the Slack app. To stop the bot accessing just one channel, remove it from that channel.

## Publishing

Use up to 4,000 characters per segment. [Text messages](https://docs.slack.dev/reference/methods/chat.postMessage/) escape Slack markup and disable link previews. Avoid broadcast mentions and never paste credentials into posts. All follow-ups in a Slack thread target the same root. Inbox replies stay in the thread.

Attach up to ten images and videos in one message. SimplePost accepts images up to 32 MiB and videos up to 1 GB each. Workspace policy and SimplePost upload limits may be lower. SimplePost requests [one upload URL per file](https://docs.slack.dev/reference/methods/files.getUploadURLExternal/), sends the bytes directly to Slack, verifies channel access again and [shares the files together](https://docs.slack.dev/reference/methods/files.completeUploadExternal/). The bot token stays on the Slack Web API. SimplePost looks up the [file share timestamp](https://docs.slack.dev/reference/methods/files.info/) when needed. If delivery is unconfirmed, check the channel before trying again.

The web composer and hosted CLI use the saved account. Use `simplepost connect` followed by `simplepost post --app-account-id ACCOUNT_ID --text "Release notes"` for hosted publishing. For hosted REST `POST /api/v1/posts` and MCP `create_post`, obtain the account ID from `GET /api/v1/accounts` or `list_accounts`. This example creates a draft.

```json
{
  "accountIds": ["ACCOUNT_ID"],
  "postingMode": "draft",
  "message": "Release notes",
  "thread": [{ "message": "Migration instructions" }]
}
```

## Local CLI, SDK and standalone API

For a single workspace, install your own bot with the scopes above. In Slack, find the workspace ID and channel ID in the `app.slack.com/client/T…/C…` URL. Use OS keychain or encrypted CLI storage and enter the bot token at the masked prompt. Add `--private-channel` when connecting a private channel.

```sh
simplepost account add slack --team-id T123ABC --channel-id C123ABC --alias releases
simplepost post --account slack:releases --text "Release notes" --video ./demo.mp4
simplepost analytics post --account slack:releases --post-id C123ABC:1720000000.000001
simplepost analytics accounts --account slack:releases
```

For unattended CLI setup and SDK environment credentials, supply `SLACK_TEAM_ID`, `SLACK_CHANNEL_ID`, `SLACK_BOT_TOKEN` and optionally `SLACK_PRIVATE_CHANNEL=true`. Keep the bot token in a secret manager. Direct SDK options and the private standalone server configuration use `credentials: { botToken, teamId, channelId, isPrivate, botUserId? }`. Supplying the bot user ID from [auth.test](https://docs.slack.dev/reference/methods/auth.test/) pins the bot as well. A directly configured bot has no OAuth installer. Its operator is responsible for controlling channel access.

```ts
import { post } from "@simple-post/sdk";

const results = await post({
  platforms: ["slack"],
  content: { text: "Release notes" },
  options: { slack: { credentials: { botToken, teamId, channelId, isPrivate: false } } },
});
const postId = results.get("slack")?.id;
```

Keep IDs as strings. A native message ID combines the channel and exact Slack timestamp, such as `C123ABC:1720000000.000001`. For SDK Inbox use `platformAccountId` in the form `T123ABC:C123ABC:public` or `T123ABC:G123ABC:private`, `accessToken` set to the bot token, and the remaining channel metadata under `credentials`. The standalone API can derive the identity from its configured credentials.

## Analytics and Inbox

- [Message analytics](https://docs.slack.dev/reference/methods/reactions.get/) report total emoji reactions as likes and Slack's thread reply count as comments. Replies may include bots and your own follow-ups. [Channel membership](https://docs.slack.dev/reference/methods/conversations.info/) appears as followers. There are no impression, click or unique reader metrics.
- Inbox loads human [thread replies](https://docs.slack.dev/reference/methods/conversations.replies/) on tracked bot messages. It skips unrelated channel messages, bots and direct messages. Reply to the original thread or add a [thumbs-up reaction](https://docs.slack.dev/reference/methods/reactions.add/) to the selected reply. Attachment-only replies are shown without downloading private files.
- Refresh is pull-based. Slack limits newer unlisted external installations to **one thread page per minute**, with at most 15 messages including the root on the first page. Internal and Marketplace-approved apps have higher quotas. Allow time for additional threads and pages. Honor `Retry-After` on rate limits.
- The connected CLI supports `simplepost inbox refresh --platform slack`, `simplepost inbox list --platform slack`, `simplepost inbox reply ITEM --text "Thanks!" --idempotency-key KEY` and `simplepost inbox like ITEM`. Hosted MCP provides `get_post_analytics`, `get_account_analytics`, `refresh_inbox`, `list_inbox_items`, `reply_to_inbox_item` and `like_inbox_item`.
- See [analytics API routes](../post-analytics/README.md), [hosted Inbox](../scheduler-app/social-inbox.md) and [standalone Inbox](../standalone-inbox.md). Hosted APIs use SimplePost IDs. Direct provider APIs use native message IDs.
