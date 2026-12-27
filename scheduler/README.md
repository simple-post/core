# SimplePost

The Scheduler app is the web UI for connecting accounts, composing posts, previewing content, publishing immediately, scheduling posts, and hosting the remote MCP server.

For hosted use, read [Get started](https://docs.simplepost.social/getting-started), [publishing](https://docs.simplepost.social/publishing), and [plans](https://docs.simplepost.social/billing).

For self-hosting and required services, see [../docs/scheduler-app/README.md](../docs/scheduler-app/README.md).

For production traces, metrics, and correlated logs, see [OBSERVABILITY.md](OBSERVABILITY.md).

## Account deletion requests

An authenticated user can request deletion from **Account settings** in iOS. An operator with the application administrator role can process a verified request at `/admin/account-deletion`. Requests are not processed automatically. Each new request alerts the operator Telegram channel, when one is configured, and must be completed within 7 days, as the deletion and privacy pages promise. Stored YouTube data is removed automatically after 24 hours. The shared App Review account can exercise the request and cancellation steps without entering the operator queue.

Completing a request cancels billing, revokes any Sign in with Apple authorization, erases account records, and queues owned uploads for storage cleanup. Workspaces the user still owns close. The user can transfer a shared workspace before deletion to retain its data and membership. Retry a request from the queue after an upstream failure. The row stays available until the user’s completion email has been sent.

## Development

For repeat checks while editing the scheduler, run
`yarn workspace @simple-post/scheduler check:cached` from the repository root.
TypeScript and Prettier still check the project. ESLint reuses results for
unchanged file contents in this checkout after the first run. For lint alone,
use `yarn workspace @simple-post/scheduler lint:cached`.

Run the regular `yarn workspace @simple-post/scheduler check` before submitting
and after changing imports, dependencies, plugins or configuration. A cached
file can depend on a change in another file. To reset the lint cache, remove
`scheduler/node_modules/.cache/eslint/scheduler`.

From the repository root (Node.js 20.9+ and Yarn 4.9.2):

```bash
yarn install --immutable
cp scheduler/.env.example scheduler/.env
# Configure Postgres, auth/encryption keys, email, storage and provider credentials.
# For personal self-hosting, set SELF_HOSTED=true and enable the intended providers.
yarn workspace @simple-post/scheduler db:migrate
yarn workspace @simple-post/scheduler dev
```

Run `db:migrate` only against your development database. For production, apply checked-in migrations with `yarn workspace @simple-post/scheduler prisma migrate deploy`. See [self-hosting](https://docs.simplepost.social/self-hosting) for dispatch and deployment setup.

Post previews are rendered by the published [`@simple-post/preview-react`](https://github.com/simple-post/preview) package. To develop the scheduler against a local checkout of that repository (expected as a sibling of `core`), link it with Yarn portals:

From `scheduler/`:

```bash
yarn preview:link      # adds portal: resolutions to core/package.json — do not commit them
yarn preview:unlink    # restores the published npm packages
```

While linked, run `yarn dev` in the `preview` repository to rebuild its packages on change; Next.js picks the output up through the portal symlinks.
