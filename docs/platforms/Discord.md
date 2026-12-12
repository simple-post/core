# Discord

Connect one bot to one server text or announcement channel. Each channel is a separate publishing destination. SimplePost calls the [Discord REST API](https://docs.discord.com/developers/resources/message) directly.

## Connect

1. Create a dedicated bot in the [Developer Portal](https://discord.com/developers/applications). Install it on the server and grant View Channel, Read Message History and Send Messages only where needed. Grant Attach Files for media and Add Reactions for likes. Enable the [Message Content intent](https://docs.discord.com/developers/events/gateway#message-content-intent) if the bot needs to read reply text. Discord can withhold message content without this access.
2. Enable Developer Mode in Discord and copy the channel ID. In SimplePost, open Accounts, choose Discord, then enter the ID and bot token. Use a bot token without the Bot prefix. User tokens, webhooks, DMs and forum channels are unsupported.
3. For self-hosting add `discord` to `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS` before building. The connection verifies the bot and channel. Discord checks effective write permissions at send time. Restrict workspace access to people authorized to read and publish in that channel.

## Publish and measure

- Compose or schedule a message of up to 2,000 characters with up to ten images or videos. SimplePost limits each attachment to 10 MiB. A message may consist solely of media. Files upload directly to Discord. Mentions do not ping anyone. Announcement-channel messages are not automatically crossposted to followers.
- The post ID is the original message snowflake. Analytics sum emoji reactions under likes. The account metric represents [approximate server membership](https://docs.discord.com/developers/resources/guild#get-guild), including people who might not see the channel. Discord supplies no per-message impressions.
- Inbox scans channel history newest first and only saves direct human replies to tracked messages. A page may be empty and still have a continuation cursor. Other conversations, bot messages, separate threads and replies to replies are excluded. Reply in place or react with a thumbs-up. If an action is uncertain, check the channel before sending again.

## Interfaces

The web app, hosted HTTP API and MCP use the connected account ID. Use `list_accounts` for MCP connection links, `create_post` for publication, the standard post and account analytics tools and the Inbox tools. The web and MCP previews show the text and media, without simulating Discord's Markdown rendering.

For local CLI setup use `simplepost account add discord` and the secret prompt. Publish with `simplepost post --account discord:news --text "Release notes"` after assigning the alias `news`. Hosted Inbox commands use the connected SimplePost workspace.

SDK options use `discord.credentials` with `botToken` and `channelId` strings. The SDK also accepts `DISCORD_BOT_TOKEN` and `DISCORD_CHANNEL_ID`. Keep credentials on the server. For the standalone HTTP server put the same fields in the account's credentials object, with optional `guildId` for Inbox permalinks. See [stateless Inbox](../standalone-inbox.md).
