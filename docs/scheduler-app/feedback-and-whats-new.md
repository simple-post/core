# In-app feedback and What's New

SimplePost asks short, optional questions at a few points in the app and shows a list of recent product changes. Agents can read the same list through the MCP `whats_new` tool, and can send feedback through `submit_feedback`, but only after the user has approved the exact text.

Apply database migrations before deploying. The migration `20261214090000_feedback_whats_new` adds the `feedback` and `feedback_prompt_state` tables, plus three nullable columns on `user`. No new cron jobs or credentials are needed.

## Prompts

Prompts are defined in `scheduler/lib/feedback/prompts.ts`. Each key has a surface, a trigger, two or three answers and optional issue chips. The server decides whether a prompt may appear (`scheduler/lib/feedback/eligibility.ts`). The client only asks.

| Key                       | Where            | When                                                |
| ------------------------- | ---------------- | --------------------------------------------------- |
| `platforms_first_visit`   | Accounts         | First visit to Accounts in the personal workspace   |
| `platform_connect_failed` | Accounts         | Returning from a failed account connection          |
| `first_post_scheduled`    | Posts            | Right after the user's first scheduled post         |
| `first_publish_result`    | Posts            | The first published post is at least 30 minutes old |
| `publish_failed`          | Failed post page | Inline "Report this problem?" on a failed post      |
| `planning_view`           | Posts            | At least 5 scheduled posts; recurring, 30% sample   |

Rules:

- One prompt per browser session, and at most one prompt in 7 days across all keys.
- Never in a user's first 2 minutes, except `platforms_first_visit`.
- Never while a dialog is open, never in the composer, and never on public pages. Only signed-in app pages render a prompt host.
- Dismissing a prompt, or seeing it and not answering, blocks that key for 60 days.
- Answering blocks that key for good. `planning_view` asks again 90 days after an answer, for a stable 30% sample of users.
- `publish_failed` is started by the user, so it ignores the 7-day cooldown, the session limit and the answered rule. Only a dismissal within 60 days hides it.
- A positive answer shows "Thanks — that helps." A negative answer opens the chips, a comment field and Send.
- The corner card and the What's New card share one corner, so they never stack.

To turn prompts off, set `FEEDBACK_PROMPTS_DISABLED` to a comma-separated list of keys, or to `all`.

## API

All routes require a signed-in session. The same routes are meant for the iOS and Android apps.

| Method | Route                                                                     | Purpose                                                                                        |
| ------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/feedback/prompts?keys=a,b&moment=&platform=&errorCode=`          | Returns `{ prompt }`: the first eligible key with its answers, chips and parameters, or `null` |
| POST   | `/api/v1/feedback/prompts/{key}/shown`                                    | Records that the prompt was shown                                                              |
| POST   | `/api/v1/feedback/prompts/{key}/dismiss`                                  | Records a dismissal                                                                            |
| POST   | `/api/v1/feedback`                                                        | Saves feedback. Limited to 20 per user per hour                                                |
| GET    | `/api/v1/whats-new?surface=web\|ios\|android&appVersion=&since=&unseen=1` | Lists release notes for that surface, in the request locale                                    |
| POST   | `/api/v1/whats-new/seen`                                                  | Marks the web list as seen                                                                     |

`POST /api/v1/feedback` accepts `source` (`in_app_prompt` or `support_form`), `promptKey`, `rating`, `category`, `issues`, `comment` (600 characters) and `context`. Only these context keys are stored: `screen`, `objectId`, `errorCode`, `platform`, `appVersion`, `clientPlatform`, `locale` and `tool`. Others are dropped.

## What's New

Entries live in `scheduler/release-notes/release-notes.json`, newest first. This file is user-facing. `CHANGELOG.md` stays developer-facing.

Each entry has an `id` that starts with its date, a `title` (80 characters), a `summary` (280), an `agentHint` (240) for agents, `importance` (`normal` or `major`), `surfaces` (`web`, `ios`, `android`, `agent`), an optional `minAppVersion`, and an optional `localized` map with `title` and `summary` per locale. `scheduler/tests/lib/whats-new/release-notes.test.ts` validates the file.

In the web app the sparkle button in the header shows a dot when there are unread entries. Opening the list marks them read. An unread `major` entry also appears once as a corner card.

For a user who has never opened the list, entries count as unread only if they were published after the user signed up. The web app and agents have separate read markers (`whatsNewSeenAt` and `agentWhatsNewSeenAt`).

## MCP

- `whats_new` (needs `posts:read`, read-only for the user's content): lists unread entries with their `agentHint`, or with `since` every entry after that time, and marks the list read for agents.
- `list_accounts` includes `whats_new_unseen` when the token has `posts:read`.
- `submit_feedback` (needs `posts:write`): sends a bug, idea, missing feature, confusing step or praise. It is limited to 5 per user per hour and stored with `source = mcp`. Post content is sent only when `include_content` is true.
- Both tools stay available after a trial ends.

## Privacy and operator alerts

Feedback stores the user ID, the answer, the chips, the optional comment and the allowed context keys. It never stores post text from the web prompts. Agent feedback stores post text only when the user opted in.

Each new piece of feedback sends a short Telegram message through the existing operator bot (`LOG_TELEGRAM_*`). The message leaves out the user's email and any post content. Sending never blocks the request, and it is skipped in tests. Set `FEEDBACK_OPERATOR_ALERTS=false` to turn it off.

Read-only checks:

```sql
SELECT "promptKey", rating, count(*)
FROM feedback
WHERE "createdAt" > now() - interval '30 days'
GROUP BY 1, 2
ORDER BY 1, 2;

SELECT source, category, left(comment, 80), context, "createdAt"
FROM feedback
ORDER BY "createdAt" DESC
LIMIT 50;
```
