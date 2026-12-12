# Farcaster

Use [Snapchain](https://github.com/farcasterxyz/snapchain) directly to publish public casts. A Farcaster ID (FID), active storage and access to a current mainnet node with HTTP reads and message submission are required. SimplePost uses the official `@farcaster/core` package to sign messages locally. A managed signing service or paid indexing API is unnecessary.

## Connect

1. [Run a node](https://github.com/farcasterxyz/snapchain#readme) or use your operator’s node. Expose the public HTTPS origin on the standard port with only the required read routes and the rate-limited `/v1/submitMessage` route. Keep administrative APIs private. SimplePost disallows redirects, credentials in URLs, subpaths, IP addresses and private network targets. The node sees public reads and signed messages. The private key stays in the client or SimplePost credential store.
2. In Accounts, choose Farcaster, enter your node origin and numeric FID. For a new signing key, use a browser wallet holding the FID’s custody address on Ethereum mainnet. The browser generates a fresh Ed25519 signer. Confirm the FID and public key match in both [gasless signatures](https://github.com/farcasterxyz/snapchain/blob/main/site/docs/pages/guides/writing-messages.mdx#3-add-a-signer). These are a self-requested `SignedKeyRequest` and a `KeyAdd` with scopes 1 and 3. They authorize casts and reactions only. The approval expires after ten minutes and the signer expires after 30 days of inactivity. A new approval needs two signatures and no transfer. Signer registration is a public network action.
3. You can also use an existing registered, dedicated Ed25519 key as `ed25519:` followed by the 32-byte seed in hexadecimal. Never supply an Ethereum private key, wallet seed phrase or recovery material. The signer needs `CAST_ADD`. Likes and recasts also need `REACTION_ADD`. Scheduler accepts only scoped off-chain signers with no permissions beyond casts and reactions. Broader on-chain signers are supported only in local mode. If an approval succeeds but saving the account fails, check the signer list and revoke the unused key.
4. If registration is pending, retry in the open dialog to verify the same signer. Disconnecting removes access from SimplePost. To invalidate a signer on the network, [revoke the key](https://github.com/farcasterxyz/snapchain/blob/main/site/docs/pages/guides/writing-messages.mdx#revoking-a-gasless-signer) using the custody account.

Self-hosters can include `farcaster` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS` and prefill the node with `NEXT_PUBLIC_FARCASTER_NODE_URL` before building. Use existing analytics and social Inbox grants. The authenticated web connection endpoint is `POST /api/connect/farcaster`. MCP and hosted CLI users follow the browser handoff. Keep signer material out of post options, prompts, shell history and logs.

## Publish and schedule

A [cast](https://github.com/farcasterxyz/snapchain/blob/main/src/core/validations/cast.rs) can include up to 10,000 UTF-8 bytes of text and four embeds. The publisher selects the standard, long or 10K wire type by byte count. Use durable public HTTPS image or video URLs up to 256 bytes each. A post permanently references its URLs. Signed or expiring links are unsuitable. The protocol does not host media files. A quote occupies one embed slot. SimplePost can publish a native thread, quote a cast or recast from the same connected account. Typed @handles remain plain text. Channel-specific posting, direct messages and paid actions are excluded.

Use the web composer or MCP `list_accounts`, `validate_post`, `preview_post` and `create_post`. Example Scheduler draft for `POST /api/v1/posts` or `create_post` follows.

```json
{
  "accountIds": ["ACCOUNT_ID"],
  "postingMode": "draft",
  "message": "Here is our weekly community update."
}
```

Local CLI sign-in uses a registered key and keychain or encrypted storage. The hidden prompt accepts the signing key. Non-interactive clients must supply matching `FARCASTER_INSTANCE_URL`, `FARCASTER_FID` and `FARCASTER_SIGNER_KEY` environment values. The SDK and standalone HTTP service use the same credentials object with `instanceUrl`, a string `fid` and `accessToken` containing the dedicated signing key.

```sh
simplepost account add farcaster --instance-url https://snapchain.example.org --fid 42 --alias team
simplepost post --account farcaster:team --text "Here is our weekly community update."
simplepost analytics post --account farcaster:team --post-id CAST_HASH
```

A successful submission means the node accepted the signed message. Consensus and visibility can take longer. If a submission times out, check the native client before retrying.

## Analytics and Inbox

Post IDs are full 20-byte cast hashes with the `0x` prefix. Analytics report likes, recasts as shares and direct replies. Account metrics report followers, following and retained casts including replies. Each metric scans up to ten pages of 500 records per shard. An unfinished count is omitted. Pruned history, impressions, clicks and private activity are unavailable through these endpoints. A recast is a reaction and has no independent cast metrics.

Inbox lists direct replies to the connected account’s tracked casts. Mentions appear as numeric FIDs. Before writing, SimplePost reads the original cast and selected reply again and checks the parent. Replying publishes a new cast in the public thread. A like creates a reaction.

[Snapchain](https://github.com/farcasterxyz/snapchain/blob/main/src/network/server.rs) applies the Inbox page size to each shard separately. SDK and standalone API clients should process the entire page, even if it exceeds the requested limit. Pass the returned cursor unchanged until there is no next cursor. Deduplicate replies by native ID because a finished shard can repeat replies while others advance. The hosted Inbox does this automatically.

Use MCP `get_post_analytics`, `get_account_analytics`, `refresh_inbox`, `list_inbox_items`, `reply_to_inbox_item` and `like_inbox_item`. The [hosted Inbox](../scheduler-app/social-inbox.md) uses connected accounts. In the connected CLI run `simplepost inbox refresh --platform farcaster` and `simplepost inbox list --platform farcaster`. The [standalone service](../standalone-inbox.md) supports listing, replying and liking with the configured account and native cast hash.
