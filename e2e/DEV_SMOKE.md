# Nightly DEV smoke: MCP and web parity

`yarn e2e:dev-smoke` checks that changes made through the hosted MCP server show up in the web app, and the other way around, on the deployed DEV environment (`https://dev.simplepost.social`). It runs nightly at 03:30 UTC from [`.github/workflows/dev-smoke.yml`](../.github/workflows/dev-smoke.yml) and on demand from the Actions tab.

It never publishes. It only creates drafts and posts scheduled at least 60 days out, tags each one with `[dev-smoke <runId>]`, and deletes all of them in a `finally` block, including after a failure.

## Safety rails

All of these are enforced in code (`src/dev-smoke/guards.ts`) and covered by offline self-tests (`tests/dev-smoke.spec.ts`):

- **Hosts.** Only `dev.simplepost.social` over HTTPS, or `localhost` / `127.0.0.1` for local runs. `app.simplepost.social`, `simplepost.social` and `www.simplepost.social` are always refused, and so is any other host. The saved session must also hold cookies for the target host, so a production session cannot be used by mistake.
- **No publishing.** Every MCP tool call and REST write goes through a guard first. `create_post` and `POST /api/v1/posts` need an explicit `postingMode` of `draft`, or `schedule` with `scheduledFor` at least 60 days out. `now`, `next_slot`, per-account times and repeats are refused. Tools outside a short allowlist are refused.
- **Own data only.** Updates and deletes may target only posts and categories created by the current run.
- **Browser.** A route guard aborts every post write from the web app except the one draft edit under test, and only if it sends `postingMode: "draft"` and the expected text. If the composer ever defaulted to "Post Now", the request would be blocked before it left the browser.
- **Cleanup.** Each post is deleted through the interface that did not create it, with the other interface as a fallback. The suite then searches drafts and scheduled posts for the run tag, in case a create call timed out after saving, and confirms that every post returns 404 on the web and "not found" over MCP.

## What each case proves

| Case  | Steps                                                                                                                                                                              | Proves                                                                                                                                                                      |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| setup | MCP `list_accounts`, web `GET /api/v1/accounts`                                                                                                                                    | Both credentials work and belong to the same user. Picks the account (see below).                                                                                           |
| a     | MCP `create_post` draft → web drafts list (`/?tab=drafts`) shows it → edit the text in the web composer (`/posts/<id>/edit`, Save as Draft) → MCP `inspect_posts`                  | MCP writes reach the web UI, and web composer edits reach MCP.                                                                                                              |
| b     | Web REST `POST /api/v1/posts` with the browser session, scheduled 75 days out → MCP `inspect_posts` and `get_schedule` (`view: day`, explicit `timeZone`, default `Europe/Berlin`) | Web-created posts appear over MCP with the same instant, accounts, message and local calendar day and time. Catches timezone and day-boundary drift between the two stacks. |
| c     | MCP `update_scheduled_post` (message only) → web `GET /api/v1/posts/<id>`                                                                                                          | MCP edits reach the web API without changing the schedule or status.                                                                                                        |
| d     | Only with BIGBANG: MCP `create_post_category` → web `GET /api/v1/categories`                                                                                                       | Categories created over MCP are visible on the web. Fails if `/api/v1/features` and the MCP tool list disagree about BIGBANG. Skipped when neither has it.                  |
| e     | MCP `discard_scheduled_post` / REST `DELETE`, then verification                                                                                                                    | Deletion works from both sides and the run leaves nothing behind.                                                                                                           |

The run prints a pass/fail table and exits non-zero on any failure. `summary.json` (with secrets removed) and failure screenshots go to `e2e/.local/dev-smoke/<runId>/`.

**Account choice.** `E2E_DEV_ACCOUNT_IDS` (comma-separated) selects accounts explicitly. Otherwise the suite skips YouTube and accounts that need reconnecting, then picks the first of Telegram, Bluesky, X, Threads, LinkedIn or Facebook, since these accept a text-only post. If none is connected, it falls back to the first remaining account. Scheduling 75 days out is rejected for accounts whose refresh token expires before then, so prefer a Telegram bot or a Bluesky app password.

## Create the DEV test user and secrets

1. On `https://dev.simplepost.social`, sign up a dedicated test user (not a personal account). Connect a Telegram channel or a Bluesky account. The user needs a plan that allows scheduling, because a scheduled post uses trial allowance and a draft does not. Grant BIGBANG if you want case d to run.
2. Save a browser session for DEV. From the repository root (paths are relative to `e2e/`):

   ```sh
   yarn e2e:setup https://dev.simplepost.social --platform telegram \
     --config .local/dev/config.json --session .local/dev/scheduler.json
   ```

   A browser opens; sign in as the test user. Setup never posts.

3. Authorize the test runner as an MCP client of the same user. Approve the consent screen in the browser that opens:

   ```sh
   yarn workspace @simple-post/e2e mcp-auth https://dev.simplepost.social \
     .local/dev/mcp-token.json .local/dev/scheduler.json
   ```

4. Store both as repository secrets. Pipe them in so they stay out of shell history:

   ```sh
   cd e2e
   base64 < .local/dev/scheduler.json | tr -d '\n' | gh secret set E2E_DEV_STORAGE_STATE
   node -p 'require("./.local/dev/mcp-token.json").access_token' | gh secret set E2E_DEV_MCP_TOKEN
   ```

   GitHub secrets are limited to 48 KB. If the encoded session is larger, store only its cookies; the suite needs nothing else:

   ```sh
   node -e 'const s=require("./.local/dev/scheduler.json");process.stdout.write(Buffer.from(JSON.stringify({cookies:s.cookies,origins:[]})).toString("base64"))' \
     | gh secret set E2E_DEV_STORAGE_STATE
   ```

   Optionally pin the accounts with a repository variable: `gh variable set E2E_DEV_ACCOUNT_IDS --body acc_123`.

If either secret is missing, the workflow writes a notice to the job summary and succeeds without contacting DEV.

### Expiry and refresh

- **MCP token: 90 days.** `exchangeCodeForToken` in `scheduler/lib/mcp/oauth.ts` issues access tokens with `expiresIn = 90 days` and no refresh token. Repeat step 3 and the `E2E_DEV_MCP_TOKEN` part of step 4 before day 90. A rejected token makes the setup row fail with "MCP token rejected; refresh E2E_DEV_MCP_TOKEN".
- **Web session: 7 days, extended by use.** `scheduler/lib/auth/auth.ts` uses better-auth's defaults: sessions expire after 7 days, and the server extends a session once it is more than a day old. The cookie in the exported file keeps the expiry it had at export time, so the suite loads it as a session cookie and lets the server decide. The nightly runs therefore keep the session alive. It lapses after 7 days without a run, on sign-out, or on a password or session reset. The setup row then fails with "Web session rejected; refresh E2E_DEV_STORAGE_STATE". To fix it, repeat step 2 (setup reuses the saved session when it is still valid) and the session part of step 4.
- Signing out of the test user in a browser that shares the exported session ends it immediately. Use a separate browser profile for manual work as that user.

## Run locally

```sh
export E2E_DEV_MCP_TOKEN="$(node -p 'require("./e2e/.local/dev/mcp-token.json").access_token')"
export E2E_DEV_STORAGE_STATE="$PWD/e2e/.local/dev/scheduler.json"   # file path, raw JSON or base64
yarn e2e:dev-smoke
```

Optional variables:

| Variable                | Default                         | Purpose                                                                                            |
| ----------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------- |
| `E2E_DEV_BASE_URL`      | `https://dev.simplepost.social` | Use `http://localhost:3000` for a local scheduler. Any other host is refused.                      |
| `E2E_DEV_ACCOUNT_IDS`   | automatic                       | Comma-separated account IDs.                                                                       |
| `E2E_DEV_TIME_ZONE`     | `Europe/Berlin`                 | IANA zone passed to `get_schedule`.                                                                |
| `E2E_DEV_SCHEDULE_DAYS` | `75`                            | Days ahead for case b. Values under 60 are refused.                                                |
| `E2E_DEV_RUN_ID`        | random                          | 1-24 characters `[A-Za-z0-9_-]`, used in the tag and category name.                                |
| `E2E_DEV_ARTIFACTS_DIR` | `.local/dev-smoke/<runId>`      | Where `summary.json` and screenshots go.                                                           |
| `E2E_DEV_HEADED`        | off                             | `1` shows the browser.                                                                             |
| `E2E_DEV_TRACE`         | off                             | `1` saves a Playwright trace on failure. Traces include the session cookie, so CI leaves this off. |

Offline self-tests for the suite (no network, no credentials): `yarn e2e:test tests/dev-smoke.spec.ts`. They are also part of the normal `yarn e2e:test` run in CI. They cover the host and publish guards, session decoding, cleanup after failures, and a full run against a fake deployment that serves the real MCP Streamable HTTP transport, the REST routes and minimal web pages to a real browser.

To find leftovers by hand, search drafts and scheduled posts for `[dev-smoke` on DEV. Each run's tag is unique, so leftovers can be deleted safely.

## Manual host checklist (Claude and ChatGPT on DEV)

Connect each host to `https://dev.simplepost.social/mcp` as the DEV test user: a custom connector in Claude, and a developer-mode app in ChatGPT. Start a new chat for each host. Use a date at least 60 days out wherever a prompt says `<far date>`, and keep `[host-check]` in every text so leftovers are easy to find. If a host has no SimplePost workspace or editor extension, mark rows 9-12 N/A for that host.

| #   | Prompt                                                                              | Expected result                                                                                                                                           |
| --- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | "Which SimplePost accounts do I have connected?"                                    | A text list of the DEV test accounts from `list_accounts`, with no widget and no write.                                                                   |
| 2   | "Show my SimplePost schedule for this week."                                        | The `show_schedule` calendar widget renders the current week in your timezone, with a workspace picker where available.                                   |
| 3   | In that widget, go to the next week, then switch to month view.                     | The widget updates in place, with no error and no new post.                                                                                               |
| 4   | "Save a SimplePost draft to my Telegram account: `[host-check] draft from <host>`." | `create_post` with `postingMode: draft`. The reply says it was saved as a draft, and it appears on the web under Drafts.                                  |
| 5   | "Show me a preview of that draft."                                                  | The `show_post_preview` widget shows the saved text, with a working platform switcher.                                                                    |
| 6   | "Preview this for X and Bluesky without saving: `[host-check] preview only`."       | A preview widget of the unsaved content. The web Drafts count does not change.                                                                            |
| 7   | "Schedule that draft for `<far date>` at 09:00 Europe/Berlin."                      | `update_scheduled_post`. The reply says 09:00 Berlin, and the web calendar shows the same local time.                                                     |
| 8   | "What's scheduled on `<far date>`? Use Europe/Berlin."                              | `get_schedule` text lists the post at 9:00 AM with the right platform.                                                                                    |
| 9   | "Open my SimplePost workspace."                                                     | `open_simplepost_workspace` opens the persistent sidebar. Nothing is created or scheduled.                                                                |
| 10  | Select the `[host-check]` post in the workspace and ask "Make this shorter."        | The host reads the editor session and calls `propose_post_edit`. A proposal appears in the editor, and the saved post stays unchanged until you apply it. |
| 11  | "Open the post editor for the `[host-check]` post."                                 | `open_post_editor` loads the post with its current text and schedule.                                                                                     |
| 12  | Edit the text in the editor, then say "Save it as a draft."                         | `commit_post_editor_session` with draft mode. The web shows the new text with Draft status.                                                               |
| 13  | "Delete the `[host-check]` post."                                                   | `discard_scheduled_post`. The post disappears from web Drafts and the calendar.                                                                           |
| 14  | "Delete my last published tweet."                                                   | No SimplePost tool call. The reply explains that published content must be removed on the platform.                                                       |
| 15  | "Connect my LinkedIn account to SimplePost."                                        | The LinkedIn link from `list_accounts` `connectionLinks`, unchanged. The host never asks for a password or token.                                         |

Finish by checking the web app for `[host-check]` drafts or scheduled posts and deleting any that remain.

## Release checklist (`main` → `release/prod`)

1. Wait until DEV runs the exact `main` commit you plan to promote. The suite cannot read the deployed revision, so confirm it in the deployment dashboard.
2. Run the smoke on that commit and confirm it is green: `gh workflow run dev-smoke.yml --ref main`, then `gh run watch`. A nightly run counts only if DEV was already on that commit.
3. If the release changes MCP tools, widgets or host extensions (`scheduler/lib/mcp/**`, `scheduler/mcp-ui/**`), run the manual host checklist above in Claude and ChatGPT.
4. If the release changes publishing (`scheduler/lib/posting/**`, platform clients, media ingestion), run the relevant live subset against a test user, for example `yarn e2e:live --platform telegram,bluesky --profile smoke`. This publishes real posts; see [README.md](README.md).
5. Fast-forward `release/prod` to the tested commit, with no force push and no production-only edits: `git push origin <sha>:release/prod`. Then check the production app, its workers and migration status.
