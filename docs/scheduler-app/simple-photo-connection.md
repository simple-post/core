# Simple Photo connection pilot

SimplePost exchanges ordinary, revocable API keys with Simple Photo after a browser user approves the two named accounts. Each application checks the verified pilot email independently. SimplePost uses its existing API-key plan entitlement and its existing `/api/v1/accounts` and `/api/v1/posts` endpoints. A linked key has the same access as any other SimplePost API key.

Deploy both applications and their additive Prisma migrations. Configure the same random server-only `PARTNER_LINK_SECRET` (at least 32 characters) on the two backends and their maintenance workers. Use a different secret per environment. `PARTNER_APP_ORIGIN` defaults to the production Simple Photo web app. Set it explicitly for staging or loopback development. SimplePost encrypts stored peer credentials with its existing scheduler encryption key.

Open **Settings → Simple Photo connection**, or choose **Choose from Simple Photo** in the personal composer. Starting from the Simple Photo account page establishes the same connection. The signed-in browser returns to the initiating app after the single approval. The scheduler imports selected media into its own storage before it is used for publication. Write-enabled, eligible SimplePost assistant sessions can browse and import the same library after approval.

The connection page shows the peer account and can revoke both issued keys. Removing or rotating the connection's ordinary API key also invalidates the pairing. Background maintenance retries acknowledgement and revocation when a peer was temporarily unavailable. Unrelated keys and existing posts are independent of this lifecycle.
