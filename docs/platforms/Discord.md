# Discord

One Discord server can supply several SimplePost destinations. Each text or announcement channel is a separate connected account, even when every channel uses the same server and bot. SimplePost calls the [Discord REST API](https://docs.discord.com/developers/resources/message) directly.

## Connect a server

1. Open **Accounts → Discord** in the intended personal or team workspace. Only the workspace owner can manage team connections.
2. Continue to Discord, sign in, choose a server you manage and authorize the application. This step installs the bot on the server. No user or bot token needs to be pasted into SimplePost.
3. Review the server name and channel IDs. Select the channels to connect and confirm. Nothing is selected by default. Each channel counts towards the hosted plan’s connected-account limit. If a channel loses access or the account limit is exceeded, the entire selection is rolled back.
4. To add more channels or another server, repeat the connection. Connecting the same channel in the same workspace replaces its credentials. Check workspace membership first. Authorized workspace members can publish to the connected channels.

To appear in the picker, a channel must be a server text or announcement channel. Both you and the bot need **View Channel**, **Send Messages**, **Read Message History**, **Attach Files** and **Add Reactions**. Verify server roles, channel overrides and membership screening if a channel is missing. SimplePost checks these permissions and your server management access again before saving and when obtaining credentials for posting, analytics and Inbox. Direct messages, forum channels, separate threads, webhooks and user tokens are unsupported.

## Register the managed bot

These steps are for the deployment operator. Users of an already configured scheduler can skip them.

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create a dedicated application and bot. On **Installation**, enable **Guild Install**. Use **None** for the public Install Link if you only want installations from inside SimplePost. The scheduler constructs its own authorization link.
2. On **Bot**, enable **Requires OAuth2 Code Grant**. Allow **Public Bot** for installations by other server managers. Enable the [Message Content intent](https://docs.discord.com/developers/events/gateway#message-content-intent) and request approval where required for reading human replies. Discord can otherwise withhold reply text. No gateway connection is needed.
3. On **OAuth2**, add the exact redirect URI `https://<your-app-host>/api/connect/callback/discord`. The origin must match `NEXT_PUBLIC_APP_URL`. For local development register the corresponding localhost URI. SimplePost uses Discord’s [advanced bot authorization](https://docs.discord.com/developers/topics/oauth2#advanced-bot-authorization) with scopes `bot identify`, Guild Install and [permission bits](https://docs.discord.com/developers/topics/permissions) `101440` for the five channel permissions above. Do not grant the bot Administrator or Manage Server.
4. Put the **Application ID** in `DISCORD_CLIENT_ID`, the OAuth2 client secret in `DISCORD_CLIENT_SECRET` and the bot token from **Bot → Reset Token** in `DISCORD_APP_BOT_TOKEN`. Use the deployment’s server-side secret manager for the scheduler and workers. Do not prefix the token with `Bot `. Include `discord` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS` before building. Keep secrets out of public variables, logs and client settings.
5. The authorization callback and channel picker each expire after ten minutes. Complete both in the same signed-in browser. The callback trusts the guild in the server-side token response. A missing guild usually means the code grant setting needs attention. The user token is used once for identity. Managed accounts store an encrypted reference and the verified IDs. Rotate a bot token by updating the operator secret on all instances. If the application ID changes, reconnect the channels.

Disconnecting an account removes that SimplePost destination. The bot may still serve other channels or workspaces. To revoke access for the entire server, remove the bot in Discord. An abandoned or denied picker does not automatically remove an installed bot.

## Manual connections

Self-hosted operators can leave **all three** application settings unset. A partial configuration disables new connections. In manual mode install your own bot, enable Developer Mode in Discord, copy a channel ID and enter it with your bot token in **Accounts → Discord**. Connect each channel separately. The manual path verifies the bot and channel. Discord enforces write permissions when sending. Existing manual destinations retain their own encrypted tokens.

## Publish and measure

- Compose or schedule a message of up to 2,000 characters with up to ten images or videos. SimplePost limits each attachment to 10 MiB. A message may consist solely of media. Files upload directly to Discord. Mentions do not ping anyone. Announcement-channel messages are not automatically crossposted to followers.
- The post ID is the original message snowflake. Analytics sum emoji reactions under likes. The account metric represents [approximate server membership](https://docs.discord.com/developers/resources/guild#get-guild), including people who might not see the channel. Discord supplies no per-message impressions.
- Inbox scans channel history newest first and only saves direct human replies to tracked messages. A page may be empty and still have a continuation cursor. Other conversations, bot messages, separate threads and replies to replies are excluded. Reply in place or react with a thumbs-up. If an action is uncertain, check the channel before sending again.

## Interfaces

The web app, hosted HTTP API and MCP use the connected account ID. Use `list_accounts` for MCP connection links, `create_post` for publication, the standard post and account analytics tools and the Inbox tools. The web and MCP previews show the text and media, without simulating Discord's Markdown rendering.

For the hosted CLI, run `simplepost connect` followed by `simplepost account add discord --hosted`. Use `--no-browser` to print the link only. Finish the selection while signed into the same personal SimplePost account. Use `simplepost account` to find connected IDs. Repeat `--app-account-id` to post to multiple channels. The API and MCP accept multiple connected IDs in `accountIds`. Keep credentials out of chats and tool arguments.

For local CLI setup use `simplepost account add discord` and the secret prompt. Publish with `simplepost post --account discord:news --text "Release notes"` after assigning the alias `news`. Hosted Inbox commands use the connected SimplePost workspace.

SDK options use `discord.credentials` with `botToken` and `channelId` strings. The SDK also accepts `DISCORD_BOT_TOKEN` and `DISCORD_CHANNEL_ID`. Keep credentials on the server. For the standalone HTTP server put the same fields in the account's credentials object, with optional `guildId` for Inbox permalinks. See [stateless Inbox](../standalone-inbox.md).
