# Hive

Publish to a personal Hive blog, review engagement and answer comments from SimplePost. **Posts and replies go on a public blockchain.** Anyone can read them and edits or deletion elsewhere cannot erase the original record. Check the destination, text and media links before publishing.

## Connect your blog

1. Choose **Accounts → Hive**. Enter the Hive username and its **private posting key** in the secure connection form. Only enter the key there or in the local CLI’s masked prompt. Keep keys out of messages, assistant chats, account options and URLs.
2. Use a separate key dedicated to posting. SimplePost checks the current [account authorities](https://developers.hive.io/glossary/) against Hive mainnet. The key must meet the account’s posting threshold by itself and cannot also be listed as the account’s owner, active or memo key. Master passwords, public keys, delegated authority and multi-key signing are unsupported.
3. For self-hosted deployments include `hive` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS`. The scheduler saves the key encrypted with the existing account secret store. The web session route `POST /api/connect/hive` takes `username` and `postingKey`. MCP uses browser handoff.
4. Hive posting keys persist until rotated. Disconnect from SimplePost when you stop using the integration. Rotate the posting key in Hive if access was exposed. After rotation, reconnect to authorize future publishing.

[Signing happens locally](https://developers.hive.io/tutorials-javascript/client_signing.html) in the process running the publisher. For hosted publishing that is the SimplePost server. The integration uses `@hiveio/dhive` to sign a single new [comment operation](https://developers.hive.io/tutorials-javascript/submit_post.html) and submits it directly to `https://api.hive.blog`. The private key never goes to the Hive node. No wallet, delegated signing service, token transfers, voting, custom operations or reward settings are used. Hive’s normal network rules, resource credits and reward defaults still apply.

## Publish and schedule

- Supply Markdown in the message. Give the post a one-line `title` of up to 255 UTF-8 bytes or let the first nonblank line become the title. For media-only posts without a title, SimplePost uses `Media`. The title, body, attachment links and metadata combined must fit within 60,000 UTF-8 bytes.
- Add up to five distinct lowercase `tags`, each up to 24 characters. Start with a letter and use letters, digits and internal hyphens. The first tag is the category. It defaults to `blog`. Community destinations such as `hive-123456` are excluded.
- Attach up to ten permanent public HTTPS media URLs. SimplePost embeds JPEG, PNG, GIF and WebP images in the Markdown and lists them in the post metadata. Videos appear as links. Local files, temporary uploads, URL credentials, query strings and fragments are unsupported. Hive does not host binary uploads. You can also write Markdown such as `![Trail map](https://example.org/map.png)` yourself. Avoid pasting temporary signed links into your text since their parameters would become public.
- Drafts and scheduled posts stay in SimplePost until publication. Allow [five minutes between posts and three seconds between replies](https://developers.hive.io/tutorials-recipes/understanding-configuration-values.html). The publisher generates a new permlink for every post or reply. It checks the [synchronous broadcast receipt](https://developers.hive.io/apidefinitions/condenser-api.html) against the locally computed transaction ID. An uncertain outcome requires checking Hive before resubmitting to avoid duplicates.

For REST, obtain the SimplePost account ID from `GET /api/v1/accounts` and save a draft with `POST /api/v1/posts`. With MCP use `list_accounts`, `validate_post`, `preview_post` and `create_post` with the same account options.

```json
{
  "postingMode": "draft",
  "message": "Here is the spring route.\n\n![Map](https://example.org/map.png)",
  "accountIds": ["ACCOUNT_ID"],
  "accountOptions": {
    "ACCOUNT_ID": { "title": "Spring ride", "tags": ["cycling", "routes"] }
  }
}
```

## Analytics and Inbox

The integration reads [Hive’s Bridge API](https://developers.hive.io/apidefinitions/bridge.html) on the same node. Indexing can lag behind publication. [Analytics](../post-analytics/README.md) shows followers, following and the profile’s post count. Post metrics include comments, reblogs as shares and positive votes as likes when a complete voter list is available. The native `total_votes` counter includes downvotes. Hive does not supply impressions or reach. In MCP use `get_post_analytics` and `get_account_analytics`.

[Inbox](../scheduler-app/social-inbox.md) reads visible comments and nested replies under your tracked blog posts. A reply is always public. SimplePost refetches the discussion and verifies the selected comment’s ancestry before signing. It skips unrelated or orphaned comments. Reads are limited to a 16 MiB discussion response. The connector excludes private messages and voting. In MCP use `refresh_inbox`, `list_inbox_items` and `reply_to_inbox_item`.

## CLI, SDK and standalone API

For a scheduler connection run `simplepost connect`. The following post command publishes immediately. Use a SimplePost Inbox item ID to reply.

```sh
simplepost post --app-account-id ACCOUNT_ID --text "Here is the spring route." --hive-title "Spring ride" --hive-tags "cycling,routes"
simplepost analytics --platform hive
simplepost inbox refresh --platform hive
simplepost inbox list --platform hive
simplepost inbox reply ITEM_ID --text "Thanks for checking the route!" --idempotency-key UNIQUE_REPLY_KEY
```

For direct publishing choose encrypted storage or the system keychain in `simplepost setup`. Use the masked prompt, or set both `HIVE_USERNAME` and `HIVE_POSTING_KEY` through secure environment configuration for noninteractive use.

```sh
simplepost account add hive --username author --alias blog
simplepost post --account hive:blog --text "Here is the spring route." --hive-title "Spring ride" --hive-tags "cycling,routes"
simplepost analytics post --account hive:blog --post-id author/PERMLINK
```

The SDK accepts the same environment variables or `options.hive.credentials` with `username` and `postingKey`. Use `verifyHiveConnection` before storing a connection. The standalone server uses those two credential fields in a protected account configuration. [Stateless Inbox](../standalone-inbox.md) takes the returned native post ID in `author/permlink` form, and the same format for comment IDs. The scheduler Inbox uses SimplePost item IDs instead.
