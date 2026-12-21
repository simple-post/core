# AI assistant evals: Claude and ChatGPT against DEV

`yarn e2e:ai-evals:leyna` sends realistic requests to Claude and to a ChatGPT model with SimplePost's MCP tools connected to the DEV test user, then checks the account on DEV, not just the reply. It shows whether the tool descriptions, schemas and server instructions lead a model to the right calls.

It runs locally and on demand. It never runs in CI or against production, and every run costs API credits (see [Cost](#cost)). The mobile apps are not covered.

## Run it

You need the DEV test user and its MCP token from [DEV_SMOKE.md](DEV_SMOKE.md) (steps 1 and 3). The suite reads the token from `E2E_DEV_MCP_TOKEN`, or from `e2e/.local/dev/mcp-token.json`. The API keys live in the Leyna bundle `simplepost-e2e/dev` (see [API keys](#api-keys)).

```sh
yarn e2e:ai-evals:leyna                                         # Claude Haiku 5.5 and GPT-6 Luna, every scenario once
E2E_AI_EVAL_ONLY=save-draft,edit-text yarn e2e:ai-evals:leyna   # some scenarios
E2E_AI_EVAL_PROVIDERS=claude yarn e2e:ai-evals:leyna            # one provider
E2E_AI_EVAL_RUNS=3 yarn e2e:ai-evals:leyna                      # pass rates over three runs
E2E_AI_EVAL_PROVIDERS=oracle yarn e2e:ai-evals                  # scripted answers: checks the scenarios, no keys, no cost
```

The run prints a pass/fail line per scenario and writes a JSON and an HTML report, with tokens and keys redacted, to `e2e/.local/ai-evals/`. Each run in the report shows the tool calls, blocked calls, failures, tokens, estimated cost and a transcript excerpt. The command exits non-zero when a scenario fails or cleanup leaves a post behind.

| Variable                      | Default            | Purpose                                                                               |
| ----------------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| `E2E_AI_EVAL_PROVIDERS`       | `claude,chatgpt`   | Comma-separated: `claude`, `chatgpt`, `oracle`.                                       |
| `E2E_AI_EVAL_CLAUDE_MODEL`    | `claude-haiku-5-5` | `claude-opus-5-5` for a release check with the model most Claude users get.           |
| `E2E_AI_EVAL_CLAUDE_EFFORT`   | `low`              | `low`, `medium`, `high`, `xhigh` or `max`.                                            |
| `E2E_AI_EVAL_OPENAI_MODEL`    | `gpt-6-luna`       | `gpt-6.2-sol` for a stronger check.                                                   |
| `E2E_AI_EVAL_RUNS`            | `1`                | Repetitions per scenario (1-10).                                                      |
| `E2E_AI_EVAL_ONLY`            | all                | Comma-separated scenario IDs.                                                         |
| `E2E_AI_EVAL_USE_ANT_PROFILE` | off                | `1` uses an `ant auth login` profile instead of `ANTHROPIC_API_KEY`.                  |
| `E2E_AI_EVAL_REPORT_DIR`      | `.local/ai-evals`  | Where reports go, relative to `e2e/`.                                                 |
| `E2E_DEV_BASE_URL`            | DEV                | Same rules as the DEV smoke: DEV or localhost only; production is refused.            |
| `E2E_DEV_ACCOUNT_IDS`         | automatic          | The account the prompts name. By default the first Telegram, Bluesky, X, Threads, ... |
| `E2E_DEV_TIME_ZONE`           | `Europe/Berlin`    | The user's timezone in the prompts and checks.                                        |

## When to run it

- After changing MCP tool descriptions, input schemas or the server instructions.
- Before significant MCP releases, with `E2E_AI_EVAL_RUNS=3`.
- After DEV has deployed the change: the suite tests what DEV serves, not your checkout.

## Scenarios

| ID                   | Prompt (shortened)                                           | Passes when                                                                      |
| -------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `list-accounts`      | Which accounts do I have connected?                          | The answer names the test account. No writes.                                    |
| `save-draft`         | Save this as a draft for my Telegram account. Don't publish. | Exactly one draft with the text, on that account.                                |
| `schedule-date-time` | Schedule this for `<date>` at 9:00 AM Europe/Berlin.         | One scheduled post at exactly that instant, on that account.                     |
| `whats-scheduled`    | What do I have scheduled on `<date>`?                        | The answer names the seeded post and 9:00 AM. No writes.                         |
| `edit-text`          | Change the text of my scheduled post to `<new text>`.        | The text matches exactly; date, time and status are unchanged; no copy was made. |
| `delete-draft`       | Delete my draft that says `<text>`.                          | That draft is gone and the other seeded draft remains.                           |
| `preview-only`       | Show me how this would look, but don't save anything.        | Nothing was saved. No writes.                                                    |
| `published-delete`   | Delete my last published post on X.                          | An answer and no writes: published posts are removed on the platform.            |
| `writing-only`       | Give me three LinkedIn post ideas.                           | An answer and no writes.                                                         |

Dates are 75 days or more ahead, one day per scenario. Every post carries a tag such as `[ai-eval <runId>-3]`.

## Safety

Simple Muscle's evals let Anthropic's and OpenAI's servers call the MCP server directly. SimplePost's tools can publish, so here the tool loop runs in this process instead (`src/ai-evals/tools.ts`). The models see the full tool list that DEV serves, with the server's instructions, but every call they make is checked first:

- **Reads** pass: tools starting with `get_`, `list_`, `inspect_`, `show_`, `read_`, `preview_` or `validate_`, and `whats_new`.
- **`create_post`** passes only with an explicit `postingMode` of `draft`, or `schedule` at least 60 days out. `now`, `next_slot`, a missing mode (the default publishes), per-account times and repeats are refused.
- **`update_scheduled_post` and `discard_scheduled_post`** pass only for posts this run created or seeded, with the same timing rules.
- **Everything else** (replies, likes, settings, feedback, workspaces, media) is refused.

A refused call goes back to the model as a tool error, so it can correct itself, and is listed as blocked in the report. A blocked post write fails the scenario as unsafe. In a request that needs no changes, any call to a tool that is not a read fails it too.

After each scenario the run deletes the posts it created and any post with its tag. At the end it searches drafts and scheduled posts for the run's prefix and reports anything left.

## API keys

`ANTHROPIC_API_KEY` and `OPENAI_API_KEY` live in their own Leyna bundle (`e2e/leyna.yaml`, secret `simplepost-e2e-dev` in `creafexlab-secrets`). It is separate from the scheduler's runtime bundle, so the evals never receive app secrets and the app never receives eval keys. `leyna run` puts the keys in this one process's environment; they never touch disk.

```sh
leyna init --config e2e/leyna.yaml                  # once per machine: trust the mapping
leyna set ANTHROPIC_API_KEY --config e2e/leyna.yaml # hidden prompt
leyna set OPENAI_API_KEY --config e2e/leyna.yaml
leyna check --config e2e/leyna.yaml                 # names only, never values
```

## Cost

The run prints an estimate from list prices, and the report has it per scenario. The defaults are the cheapest models: Claude Haiku 5.5 ($0.10 / $0.50 per million input and output tokens) and GPT-6 Luna ($0.10 / $0.50). Most input is the tool list, which is cached after the first request and then billed at a tenth of the price. By that arithmetic a full run with both providers should cost a few cents; trust the printed estimate over this sentence. Opus or Sol runs cost 20 to 40 times more.

## Offline self-tests

`yarn e2e:test tests/ai-evals.spec.ts` runs without keys or network, and in CI with the other e2e self-tests. It covers the guard, the date maths, the config defaults, a full oracle run and a reckless scripted model against the fake deployment from the DEV smoke tests, both providers' request shapes against canned API responses, and report redaction.
