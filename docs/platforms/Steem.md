# Steem and Steemit

SimplePost connects to [Steem](https://steem.com/) directly through the public Steemit node at `https://api.steemit.com/`. One connection represents one Steem author. **Posts and replies are public and remain in blockchain history.** Even if a front end later hides or edits a post, its original content can still be recovered.

## Connect an author

In Accounts, select your workspace, choose Steem, and enter the username without `@` and a **dedicated private posting key** in WIF format. Use a separate key for this integration. The posting key grants permissions beyond writing articles, so keep it private. Never submit your master password, active key, owner key or memo key. Never paste secrets into a post, an MCP conversation, a command-line argument or a support request.

SimplePost derives the public key locally and checks the account's [on-chain authorities](https://developers.steem.io/api/condenser_api/get_accounts.html). A single listed posting key must satisfy the posting threshold without co-signers. Keys also listed for active, owner or memo access on this account are rejected. Delegated or multisignature-only posting access is unsupported. To revoke access, remove this dedicated key from the account's posting authority and disconnect the account in SimplePost.

For self-hosting, include `steem` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS` before building Scheduler. Configure the normal Scheduler encryption key and grant `POST_ANALYTICS` and `SOCIAL_INBOX` where needed. The web form uses authenticated `POST /api/connect/steem` with `username` and `postingKey`. Scheduler encrypts the saved key. The key stays with the signing process and never goes to the Steem node. The integration uses [dhive](https://github.com/openhive-network/dhive) for local serialization and signing, with the Steem mainnet chain ID pinned explicitly.

## Publish an article

Write Markdown and choose an optional single-line title. SimplePost defaults to the first 60 characters of the first line or “Media” for attachments alone. Titles are limited to 255 UTF-8 bytes. Enter up to five unique lowercase tags, each up to 24 letters, digits or internal hyphens. The first is the Steemit category. The default is `blog`. Community destinations such as `hive-129948` are excluded.

You can attach up to ten permanent public HTTPS media URLs. The post embeds images and links to videos. Use stable URLs without credentials, query strings or fragments. SimplePost does not host media on Steem. The links are permanent in the post history even if the files disappear. The combined title, body and metadata must fit in 60,000 UTF-8 bytes, leaving space for the signed transaction.

Scheduler supports drafts and scheduled delivery. For `POST /api/v1/posts` and MCP's `validate_post` and `create_post`, use the account ID returned by `list_accounts`. Do not send credentials in the post.

```json
{
  "accountIds": ["ACCOUNT_ID"],
  "postingMode": "now",
  "message": "Here is the **new release**.",
  "accountOptions": {
    "ACCOUNT_ID": { "title": "Release notes", "tags": ["news", "software"] }
  }
}
```

Every write signs one [comment operation](https://developers.steem.io/api/broadcast_ops/) with a fresh permlink. The operation has an empty parent author for an article and an exact comment parent for a reply. Publication requires account resource credits and observes Steem's posting intervals. Allow more than five minutes between root articles on the same account. SimplePost reserves that interval for each author after a submission attempt. Another scheduled article waits in the queue while other authors can publish. SimplePost verifies the returned transaction ID and block number. A timeout may mean that the transaction already succeeded. Check the author page or thread before retrying. This connector does not vote, transfer assets or perform wallet operations.

## CLI and SDK

For local signing, configure the OS keychain or encrypted file storage. The CLI asks for the private posting key with hidden input. Non-interactive login reads `STEEM_USERNAME` and `STEEM_POSTING_KEY` from the environment. Avoid leaving keys in shell history or committed environment files.

```sh
simplepost account add steem --username alice --alias blog
simplepost post --account steem:blog --text "Here is the new release." --steem-title "Release notes" --steem-tags news,software
simplepost analytics accounts --account steem:blog
simplepost analytics post --account steem:blog --post-id alice/PERMLINK
```

The SDK accepts `options.steem` with `title`, `tags` and `credentials` containing `username` and `postingKey`. The same environment variables work with the SDK. Standalone HTTP accounts use that credential shape in the server's private configuration. To use the hosted CLI, run `simplepost connect` and replace `--account steem:blog` with `--app-account-id ACCOUNT_ID` when posting.

## Analytics and Inbox

Post analytics report positive votes as likes and total nested comments. Provider metrics include net votes and downvotes when reported. Account analytics include followers, following and the chain's post count, which includes replies. Steem does not provide impression counts here. Use `GET /api/v1/posts/{id}/analytics` and `GET /api/v1/analytics/accounts` or MCP's `get_post_analytics` and `get_account_analytics`.

Inbox reads the [indexed Steemit discussion](https://developers.steem.io/api/bridge/) for tracked posts and checks both the root author and the target comment before replying. Hidden or unindexed comments may be missing. Very large discussions exceeding the 8 MiB response limit cannot be refreshed. Inbox supports reading and replying to comments, including nested replies.

```sh
simplepost inbox refresh --platform steem
simplepost inbox list --platform steem
simplepost inbox reply ITEM_ID --text "Thanks for reading!" --idempotency-key UNIQUE_REPLY_KEY
```

These commands use Scheduler. Equivalent calls are `POST /api/v1/social/inbox/refresh`, `GET /api/v1/social/inbox?platform=steem` and `POST /api/v1/social/items/{id}/reply`. MCP tools are `refresh_inbox`, `list_inbox_items` and `reply_to_inbox_item`. The [standalone Inbox API](../standalone-inbox.md) uses native `author/permlink` IDs for both posts and comments.
