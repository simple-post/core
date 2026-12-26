# MCP server

Google requires SimplePost to keep YouTube in the signed-in web app. The MCP server, hosted API, CLI and external AI connectors cannot prepare, schedule or publish YouTube videos or access YouTube data. For a mixed request, MCP skips YouTube and continues with the other destinations. Add YouTube yourself before the post goes live. [Add YouTube to a scheduled post](https://docs.simplepost.social/youtube-web-app).

Posts that include YouTube are still shown, with the text, media, time and status saved in SimplePost. YouTube links, errors and analytics are available only in the web app.

The Scheduler hosts the remote MCP endpoint and keeps connected social credentials on the server. The canonical [MCP guide](https://docs.simplepost.social/mcp) covers client installation, OAuth, tools, drafts, scheduling, media, and interactive previews.

## Client setup

Connect social accounts in the [web app](https://app.simplepost.social/accounts), then follow [ChatGPT](https://docs.simplepost.social/mcp#chatgpt), [Claude](https://docs.simplepost.social/mcp#claude), or [other client setup](https://docs.simplepost.social/mcp#client-setup). Hosted MCP is included in every paid plan and the active trial; no API key is needed for OAuth.

For Claude Code:

```bash
claude mcp add --transport http simplepost https://app.simplepost.social/mcp
```

Run `/mcp` and complete browser authorization. The remote server cannot read local filesystem paths. [Media upload requirements](https://docs.simplepost.social/mcp#media).

## Self-hosting and development

Run the [Scheduler app](../scheduler-app/README.md). Use your deployment's `/mcp` endpoint instead of the hosted origin. Locally it is `http://localhost:3000/mcp`; clients must be able to reach that origin and complete OAuth. The stateless REST server does not host MCP.

Tool registrations live in [`scheduler/lib/mcp/server.ts`](../../scheduler/lib/mcp/server.ts); implementations live in [`scheduler/lib/mcp/tools`](../../scheduler/lib/mcp/tools/). Widgets use MCP Apps with text/structured fallbacks. Build widgets with `yarn workspace @simple-post/scheduler build:mcp-widgets` from the repository root, or use the Scheduler's `dev`/`build` commands which include this step.

## Replying on Threads

Use `reply_to_post` with `posts:write` for one immediate reply from a personal Threads account. Supply `accountId` from `list_accounts`, `message`, a unique `idempotencyKey` and the exact numeric Threads media ID as a string in `parentPostId`. Optional `media` uses the same format as `create_post`. The tool disables automatic reposts. After a timeout, retry the same request with the same key.

A permalink or shortcode cannot substitute for a media ID. [Meta restricts replies outside your own threads](https://developers.facebook.com/documentation/threads/retrieve-and-manage-replies/create-replies/). SimplePost checks the parent before publishing. Meta can still reject the reply.

Check `postingResults` for publication success, the reply's `postId` and its `postUrl` when available. For both `reply_to_post` and Threads replies via `create_post`, `parentPostId` comes from Meta's response after publication. A `replyVerification` of `verified` means the observed parent matches the requested ID. A `mismatch` means it differs. An `unverified` result means Meta did not confirm the parent. In both cases the reply already published. Check Threads and do not resend.

## Analytics and Social Inbox

These tools require the corresponding SimplePost feature grant. Omit `workspaceId` for Personal or pass a team workspace ID from `list_workspaces`. Existing SimplePost connections can use these tools when their accounts have the corresponding feature.

| Tool | What it returns or does |
| --- | --- |
| `get_analytics_summary` | Dashboard totals, comparisons, chart data, account and platform breakdowns, follower history, and best posting time slots. Supports dashboard periods, custom dates, timezone, and platform/account filters. |
| `list_post_analytics` | The sortable, paginated published post list. |
| `get_post_analytics` | Combined and per-account metrics, native metrics, and snapshot history for delivery IDs from the analytics list or team review history. |
| `get_account_analytics` | Latest account metrics, metric coverage, and reauthorization guidance. |
| `refresh_analytics` | Bounded refresh for selected posts, platforms, or a period. The result reports refreshed, failed, and skipped counts. |
| `list_inbox_items` | Paginated comments, replies, and quotes with source previews, current reply and like status, and account sync state. |
| `refresh_inbox` | Bounded provider sync. Check `hasMore` and provider status before retrying. |
| `reply_to_inbox_item`, `like_inbox_item` | Act as the receiving account. Check the item's capabilities and preserve the idempotency key on reply retries. |

YouTube Inbox activity and account sync details are available in the signed-in web app. MCP Inbox tools skip YouTube, including when a request selects multiple platforms.

Analytics reads and Inbox reads use the ordinary read scopes. Explicit refresh and Inbox actions require `posts:write`. A team workspace refresh or Inbox action also requires workspace ownership. Metrics and interaction types depend on provider support and the account's connected permissions. Provider authorization still happens in a browser using the returned links. See [post analytics](../post-analytics/README.md) for the metric model.

## Team workspace tools

A single SimplePost connection covers Personal and the team workspaces available to the user. Workspace reads use `posts:read`, and changes use `posts:write`. The server checks the Team Workspaces feature and applies the same membership, administrator, and approver permissions as the web UI. Members can collaborate while publishing remains subject to the owner's plan.

- Use `list_workspaces` to find Personal, team workspace IDs, and pending invitations. Send the exact `workspaceId` on each team call, so parallel or unrelated calls cannot change the target.
- Use `get_team_workspace` for settings, members, files, workflow states, posts, reviews, discussion, and deliveries. Use the current IDs and revision when changing a post.
- Use `update_workspace_post` for creating and editing drafts, moving states, submitting for review, voting to approve or request changes, commenting, scheduling, and deletion. Approvers can approve directly. Approval schedules a timed post automatically. For an untimed approval, pass a future plannedAt to release. Moving back to Draft removes scheduled deliveries and clears approval.
- Use `manage_workspaces` to create or join a workspace or change the Personal Workspace name, color, and logo. Use `manage_team_workspace` for team identity, member roles, invitations, file removal, and admin-only workspace deletion. Read the workspace again when a revision is stale.
- Use `get_workspace_connections` for connected accounts and connection links. Owners can disconnect with `disconnect_workspace_account`. Connect and reconnect are completed through the provider's authorization flow.
- Use `upload_workspace_file` to add a registered attachment or media URL to the private library. It uses the same 500 MiB upload ceiling and accepted formats as `upload_media`. Image and provider limits still apply. `read_workspace_file` returns file details and supports reading the bytes in chunks.
- Workspace posts support the same connected platforms and per-account options as Personal. Use one variant per selected account. Each variant can carry its own caption, file IDs, and thread segments. Quote sources must come from the same workspace. Auto-repost settings and quote sources are included in the approved version. A release uses the same provider validation and plan limits as Personal.

## Workspace calendars

Pass `workspaceId` to `get_schedule` for day, week, or month data or to `show_schedule` to open that workspace in the interactive calendar. Personal remains the default. Team calendars show planned posts, workflow states, and actual delivery status. Personal recurring slots stay in the Personal calendar.

The MCP App calendar and publishing workspace both offer a workspace picker for eligible users after connecting SimplePost. Changing workspaces keeps the date, view, and timezone. Connected Accounts shows the destinations for the selected workspace. With the appropriate team role, the calendar can save a team draft, submit it for review, approve it, and schedule the approved version. Approval schedules posts with a publication time.

## Contract checks

Run `yarn docs:export` from the repository root with a sibling docs checkout, then the docs workspace checks. They verify tool coverage and help links. Update the canonical tool guide with any registration or schema change. Read [release checks](https://docs.simplepost.social/release-policy#documentation-release-checklist).
