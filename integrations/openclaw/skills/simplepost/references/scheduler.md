# SimplePost App

Use the Scheduler app when humans need a browser UI and when AI clients need account-backed MCP access.

## What It Provides

- User login and account ownership.
- Social account connection through OAuth or platform-specific manual setup.
- Encrypted connected-account secret storage.
- Browser compose, preview, validation, posting, drafts, and scheduling.
- S3-compatible media upload with public URLs.
- Per-account platform options. Google requires SimplePost to keep YouTube in the signed-in web app. The MCP server, hosted API, CLI and external AI connectors cannot prepare, schedule or publish YouTube videos or access YouTube data.
- `/mcp` remote MCP server for AI assistants.
- `/api/v1/*` routes used by the app, scheduler-connected CLI, MCP, and user-managed API keys.

## Local Development

This section is for an explicitly requested self-hosted development setup. Never inspect existing credential files, copy production secrets, or run a migration against a user's existing database as a connectivity check. The user configures a new isolated development environment using the repository's example configuration through their trusted editor or secret manager.

```bash
yarn install
yarn workspace @simple-post/scheduler db:migrate
yarn workspace @simple-post/scheduler dev
```

`NEXT_PUBLIC_APP_URL` should match the reachable app URL used for OAuth callbacks, CLI authorization, and MCP metadata.

Uploaded media uses public URLs that are internet-accessible to anyone with the URL. A draft is not private media storage. Obtain approval for that exposure before uploading private, sensitive, or embargoed assets. Publishing also sends content and media to the selected social platforms and requires explicit authorization for the exact action and payload.

## Scheduled Dispatch

Scheduled posts require a trusted worker or cron to call. Each run also refreshes connected-account credentials nearing expiry, so it should run regularly even if no posts are expected:

```bash
curl -X POST "$NEXT_PUBLIC_APP_URL/api/internal/scheduled-posts/dispatch" \
  -H "Authorization: Bearer $SCHEDULED_POST_DISPATCH_SECRET"
```

## API Keys

Users can create API keys on the Scheduler app API Keys page. The raw key is shown once, stored only as a SHA-256 hash, and can later be deactivated or rotated. Send the key only to the trusted SimplePost deployment that issued it; do not log it or reuse it with another host. Authenticate requests with this HTTP header:

```http
GET /api/v1/accounts
Authorization: Bearer <SimplePost API key>
```

The OpenAPI document at `/api/openapi.json` includes the `apiBearerAuth` security scheme and API-key management routes.

## Agent Guidance

- MCP returns user-bound `connectionLinks` for adding a social account. The link continues through SimplePost sign-in to provider authorization, or opens the manual setup form. The user approves access in the browser and returns to chat; refresh accounts to verify. Disconnecting or reconnecting an existing account remains in the Scheduler app Accounts page.
- Use Scheduler-connected accounts for OAuth-backed user workflows.
- Use the self-hosted HTTP server instead when no UI, OAuth, user model, or scheduling is needed.
