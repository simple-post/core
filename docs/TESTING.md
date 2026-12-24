# Testing

This page lists every test suite in this repository, where it runs and when. The mobile apps have their own repositories and are not covered here.

## Suites

| Suite                       | What it checks                                                                                                                                                               | Where                                                  | When                                                                                                               |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| SDK and server unit tests   | Platform adapters, validation, publishing logic                                                                                                                              | GitHub Actions (`check.yml`, `sdk`)                    | Every PR                                                                                                           |
| CLI tests                   | CLI commands and parsing                                                                                                                                                     | GitHub Actions (`check.yml`, `source`)                 | Every PR                                                                                                           |
| Scheduler unit tests        | API routes, services, components and MCP tools with the database mocked (`scheduler/tests`)                                                                                  | GitHub Actions (`check.yml`, `scheduler`)              | Every PR                                                                                                           |
| Scheduler integration tests | Routes, services and MCP tools against a real Postgres (`scheduler/integration`). Includes the web ↔ MCP suites below                                                        | GitHub Actions (`check.yml`, `scheduler`, Postgres 17) | Every PR                                                                                                           |
| e2e offline tests           | Test runner logic, CLI, widget bundles in a fake host, DEV smoke guards (`e2e/tests`)                                                                                        | GitHub Actions (`check.yml`, `browser`)                | Every PR                                                                                                           |
| DEV smoke                   | MCP and web UI against the deployed DEV app with one test user; drafts and far-future schedules only ([`e2e/DEV_SMOKE.md`](../e2e/DEV_SMOKE.md))                             | GitHub Actions (`dev-smoke.yml`)                       | Nightly at 03:30 UTC, on demand, and before promoting `main` to `release/prod`                                     |
| AI assistant evals          | Claude Haiku 5.5 and GPT-6 Luna with SimplePost's tools on DEV: tool choice, drafts, schedules, edits, deletes, read-only requests ([`e2e/AI_EVALS.md`](../e2e/AI_EVALS.md)) | A developer machine, against DEV; costs API credits    | After changing tool descriptions, schemas or server instructions, and before significant MCP releases. Never in CI |
| Manual host check           | 12 to 15 prompts in Claude and ChatGPT connected to DEV, for widget behaviour ([`e2e/DEV_SMOKE.md`](../e2e/DEV_SMOKE.md))                                                    | A person, on DEV                                       | Before releasing MCP or widget changes                                                                             |
| Live posting suite          | Real posts to real social accounts through MCP, web UI and CLI ([`e2e/README.md`](../e2e/README.md))                                                                         | A developer machine, against production                | Manually; a subset before releases that change publishing                                                          |

## Web ↔ MCP integration suites

These live in `scheduler/integration` and run with the other integration tests. Each one drives the web API and the MCP server as the same user against the same database.

| File                            | Covers                                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `parity-posts.test.ts`          | Create, read, update and delete in both directions, BIGBANG fields, recurring posts, concurrent edits    |
| `parity-editor.test.ts`         | MCP editor sessions against posts created and changed on the web                                         |
| `parity-scheduling.test.ts`     | Posting slots, next slot, categories, timezones and the editor slot picker                               |
| `parity-workspaces.test.ts`     | Team workspace approvals, the role matrix, team-only members, guest approvals, isolation                 |
| `parity-accounts-media.test.ts` | Accounts and disconnected publications, media library, series                                            |
| `parity-social.test.ts`         | Feed, Inbox, analytics, settings, What's New, feedback                                                   |
| `mcp-tools-posts.test.ts`       | Post tools without other coverage: discard, preview, UTM, LinkedIn PDF, Instagram Stories, first comment |
| `mcp-tools-workspaces.test.ts`  | Workspace management, connections, files and non-member isolation                                        |
| `mcp-tools-media.test.ts`       | Media library, series and Simple Photo tools                                                             |
| `mcp-tools-photo-video.test.ts` | Photo-video tools and video depth URL checks                                                             |
| `mcp-access-matrix.test.ts`     | Tools listed and callable for each combination of features, billing state and scopes, compared with REST |
| `mcp-output-schemas.test.ts`    | Every tool's structured output validated strictly against its declared output schema                     |

The shared harness is in `scheduler/integration/support/`:

- `harness.ts` has the fixtures (`createUser`, `connectAccount`, `mintMcpToken`, `removeUsers`) and two clients. `web(userId)` calls the real `app/api` route handlers as a browser session. `mcp(token)` calls tools through the real `/mcp` route with a real OAuth token.
- `mocks.ts` has the module mocks every file declares. Nothing in these suites publishes or calls a social network.

### Known bugs and open decisions

- **Known bugs:** a test that pins down a bug is written for the correct behaviour and marked `it.failing`, with a `// KNOWN BUG:` comment naming the code. CI stays green while the bug exists. When someone fixes it, the test starts passing and Jest reports the `it.failing` as a failure: change it to `it`.
- **Open decisions:** a difference that may be intended is asserted as it is today, under a `// CURRENT BEHAVIOR (decision pending):` comment. Search for both markers to see the current list.

## Run the integration tests locally

The integration config only accepts a disposable localhost database whose name ends in `simplepost_review`.

```sh
# Throwaway Postgres, migrations and the full integration suite, then cleanup:
yarn e2e:reliability

# Or against a database you manage:
cd scheduler
export INTEGRATION_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/simplepost_review
DATABASE_URL=$INTEGRATION_DATABASE_URL yarn prisma migrate deploy
yarn jest -c jest.integration.config.cjs --runInBand                          # everything
yarn jest -c jest.integration.config.cjs integration/parity-posts.test.ts     # one file
```

Run the whole suite in band: some older files clear whole tables in `beforeEach`.
