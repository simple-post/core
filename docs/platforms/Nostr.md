# Nostr

SimplePost signs public notes locally in the publishing process and sends them directly to the Nostr relays you select. No indexer, bridge, wallet or particular relay is required. [NostrMash](https://nostrmash.com/stats/people) reports active authors across the relays it observes. Its numbers describe a sample of public activity, and one person can have multiple identities.

## Connect a dedicated social identity

1. Create a fresh, **social-only** identity in a trusted Nostr client. Back it up privately. Use only its [NIP-19](https://github.com/nostr-protocol/nips/blob/master/19.md) secret beginning with `nsec1`. Never enter a seed phrase, wallet credential or key shared with another identity. Possession of this key gives full signing authority for the identity.
2. Select one to three public `wss://` relays accepting ordinary reads and writes. Use the standard TLS port and a DNS name. Credentials, query strings, IP literals, private network destinations and redirects are blocked. Relays requiring authentication, payment or proof of work may reject notes.
3. In **Accounts → Nostr**, enter your relay URLs and dedicated key and confirm its purpose. The scheduler stores the key encrypted for unattended posting. The website and workers need outbound secure WebSockets. On self-hosted deployments include `nostr` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS`.
4. The connection check derives the public key and tests a read subscription. Your public key is visible to the relays. A successful read does not guarantee write access. Reconnect with the same identity to replace the relay list.

Disconnecting cannot revoke a copied key or recall a note. If a key is exposed, retire the identity. SimplePost provides no raw signing, wallet pairing, payments, zaps, private messages or relay authentication.

## Publish and schedule

Compose a public note of up to 10,000 characters, including links. Attach up to four images or videos using durable public HTTPS URLs without query strings. The URLs become part of the text and SimplePost adds [NIP-92 media metadata](https://github.com/nostr-protocol/nips/blob/master/92.md). Host media where it can stay public. Relays receive links and metadata only.

For local CLI use, select OS keychain or encrypted file storage first, then enter the dedicated secret at the masked prompt. Replace the example relay names with the public relays you use.

```sh
simplepost account add nostr --alias news --relays wss://relay.example,wss://second.example
simplepost post --account nostr:news --text "Community update"
simplepost analytics post --account nostr:news --post-id EVENT_ID
```

For unattended local setup supply `NOSTR_SOCIAL_NSEC` and comma-separated `NOSTR_RELAYS` through a secret manager. Never place the secret in command arguments, a post, a chat or a tracked file. SDK and standalone credentials are `{ accessToken, relays, publicKey }`. The access token field holds the dedicated social key, `relays` is an array and the optional public key pins the sender to its lowercase hex identity. Protect any standalone credentials file as a secret.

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
