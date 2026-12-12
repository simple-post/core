# Nostr

SimplePost sends signed public notes directly to your relays. No indexer or specific signer provider is required.

## Connect a remote signer

1. Keep the identity private key on a device you control. Create a [NIP-46](https://github.com/nostr-protocol/nips/blob/master/46.md) pairing link in your signer with one to three public WSS relays. The signer must support NIP-44 v2. Treat the entire link as a temporary secret.
2. In **Accounts → Nostr**, paste the `bunker://` link and choose one to three public publication relays. Use standard TLS ports and public DNS names without credentials or query strings. The website and workers need outbound secure WebSockets. On self-hosted deployments include `nostr` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS`.
3. Approve SimplePost in the signer for public notes and reactions only (kinds 1 and 7). The scheduler stores an encrypted client session bound to the returned public identity. It discards the pairing link. The connection check tests public reads. Relays can still reject writes.
4. Keep your signer online with those restricted approvals for scheduled posts. Revoke the session in your signer when disconnecting. Disconnecting cannot recall a public note.

## Publish and schedule

Compose a public note of up to 10,000 characters, including links. Attach up to four images or videos using durable public HTTPS URLs without query strings. The URLs become part of the text and SimplePost adds [NIP-92 media metadata](https://github.com/nostr-protocol/nips/blob/master/92.md). Host media where it can stay public. Relays receive links and metadata only.

For local CLI use, select OS keychain or encrypted file storage first, then enter the signer link at the masked prompt. Replace the example relay names with the public relays you use.

```sh
simplepost account add nostr --alias news --relays wss://relay.example,wss://second.example
simplepost post --account nostr:news --text "Community update"
simplepost analytics post --account nostr:news --post-id EVENT_ID
```

For unattended local setup supply `NOSTR_BUNKER_URL` and comma-separated `NOSTR_RELAYS` through a secret manager. Never place the secret in command arguments, a post, a chat or a tracked file. SDK and standalone credentials are `{ accessToken, relays, publicKey }`. Use the session returned by `await connectNostrSigner(link)` as `accessToken`, `relays` is an array and the optional public key pins the sender to its lowercase hex identity. Protect any standalone credentials file as a secret. The local CLI and SDK also support a dedicated social-only `nsec` via `NOSTR_SOCIAL_NSEC` if you accept full custody of that identity on your machine. Never reuse a wallet key. Hosted connections reject raw identity keys.

For hosted use, select a connected account or pass `--app-account-id ACCOUNT_ID` in the CLI. This draft works with `POST /api/v1/posts` and MCP `create_post`. Use `list_accounts`, `validate_post` and `preview_post` before publishing. Schedule through SimplePost. Only public notes are signed.

```json
{"accountIds":["ACCOUNT_ID"],"message":"Community update","postingMode":"draft"}
```

Under [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md), each note has a signed, 64-character hex event ID. The same signed event goes to every selected relay. A positive acknowledgement for that exact ID from at least one relay counts as success. Check your profile before retrying an unconfirmed send. Other clients can use the returned [Nostr URI](https://github.com/nostr-protocol/nips/blob/master/21.md).

## Analytics and Inbox

Post analytics count verified replies, distinct authors of positive reactions and distinct reposters. Account analytics show observed notes and, when available, a following count from the latest [public contact list](https://github.com/nostr-protocol/nips/blob/master/02.md). The post total is omitted for incomplete or capped reads. Global followers, reach and impressions are unavailable.

Reads cover up to 100 recent matching events per relay in each activity query. Signatures, event IDs and filters are checked locally. Duplicate events count once. Counts may be incomplete because of relay retention, availability, filtering and the query limit. Changing relays can change both analytics and Inbox.

Inbox shows public [NIP-10 replies](https://github.com/nostr-protocol/nips/blob/master/10.md) to tracked notes. SimplePost verifies the author of the tracked post and the selected reply's thread before replying or adding a [NIP-25](https://github.com/nostr-protocol/nips/blob/master/25.md) `+` reaction. Both actions are public.

- Grant the appropriate analytics and Inbox permissions. Use `simplepost inbox refresh --platform nostr` and `simplepost inbox list --platform nostr` on a connected CLI.
- Hosted MCP includes `get_post_analytics`, `get_account_analytics`, `refresh_inbox`, `list_inbox_items`, `reply_to_inbox_item` and `like_inbox_item`.
- See [analytics](../post-analytics/README.md), [hosted Inbox](../scheduler-app/social-inbox.md) and [standalone Inbox](../standalone-inbox.md) for the corresponding HTTP requests. Use the native hex event ID in standalone requests.
