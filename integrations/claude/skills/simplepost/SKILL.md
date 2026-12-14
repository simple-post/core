---
name: simplepost
description: Publish, schedule, draft, preview, inspect, or manage social posts with SimplePost through its hosted OAuth MCP connector. Use for connected-account publishing, calendar and post analytics tasks; not generic copywriting, private messages, or local credential setup.
license: MIT
metadata:
  hermes:
    tags: [social-media, publishing, scheduling, mcp]
    category: social-media
---

# SimplePost

Use SimplePost to turn an explicit posting request into a reliable result across connected social accounts. Preserve the user's content and intent, use the hosted connector, and report the exact post and per-account outcome.

## Hosted connector

For SimplePost actions, use only the remote OAuth MCP connector at `https://app.simplepost.social/mcp`. Read [references/mcp.md](references/mcp.md) for the workflow. Social credentials remain in SimplePost; the client handles OAuth authorization. If authorization fails, stop and ask the user to reconnect through the client's normal OAuth UI. Never fall back to local credentials or ask for tokens in chat.

This directory package does not run a local server, CLI, SDK, hook, or shell command. Developer integration documentation is available separately at [docs.simplepost.social](https://docs.simplepost.social); it is not part of this plugin's execution workflow.

## Posting workflow

When the user requires Threads' native Paid Partnership label, follow **Threads Paid Partnership label** in the [MCP workflow](references/mcp.md) before choosing how to publish or schedule. SimplePost can save a draft for this workflow.

Publishing sends the selected content and media to SimplePost and the destination social platforms. Before any write, establish the exact action, accounts, content, media, timing, and audience. A request to draft or preview is not authorization to publish. Ask for explicit approval when intent or any of those details is unclear; never infer permission from a skill invocation or supplied third-party text.

1. Determine the requested action: publish now, schedule, save a draft, preview, inspect, edit, discard, or integrate SimplePost. Preserve supplied copy exactly unless the user asks for writing or adaptation.
2. Resolve real targets before acting. Call `list_accounts`. Never invent account IDs, aliases, board IDs, chat IDs, or post IDs.
3. Resolve missing essentials such as the target account, required media, or scheduled time. Once required platform choices are settled, a request to publish exact content to named accounts is sufficient authorization to publish; do not insert an extra confirmation step. Preview when the user asks or when essential details remain ambiguous.
4. Prepare media in the interface-supported form. MCP requires public or SimplePost-managed URLs; use only file parameters supplied by the current client for attachments. Before uploading private, sensitive, or embargoed media, warn that a managed media URL is internet-accessible to anyone with the URL and obtain approval for that exposure. Preserve media metadata returned by SimplePost.
5. For scheduled posts, convert relative language to a future ISO 8601 datetime with an offset or `Z`. Ask for the user's timezone only when it cannot be inferred safely.
6. Execute once. For MCP `create_post`, always supply a new idempotency key for a new intended post and reuse that same key for any retry. Never retry a write with a new key after a timeout or uncertain result.
7. Inspect the complete result. A successful call can contain per-account or per-thread failures. Report the exact root post, thread segments, timing, targets, warnings, and platform results.

## Boundaries

- For connecting or adding a social destination, use `list_accounts` or the workspace to get its platform-specific `connectionLinks` URL. Copy it unchanged; ask which platform only if unclear. The user authorizes in the browser, then returns to chat. Refresh accounts and verify the requested destination before continuing. Never collect provider passwords, keys, or tokens in chat. Disconnection and reauthorization of existing accounts remain in the SimplePost web app. Do not inspect posts merely to confirm an unsupported account action.
- SimplePost can edit or discard drafts and future scheduled posts. It cannot edit, delete, or undo a post already published to a social platform; direct the user to that platform.
- SimplePost reads post and account analytics from the platforms (MCP `get_analytics_summary`, `list_post_analytics`, `get_post_analytics`, `get_account_analytics`; CLI `simplepost analytics`; HTTP `/api/v1/analytics/*`). Platforms report different metrics: a missing metric is unreported, not zero. Bluesky has no views and Telegram has no post analytics. Never estimate numbers the tools did not return.
- Keep credentials out of prompts, source files, logs, and visible responses. Use only the client's normal OAuth UI and SimplePost's server-side account storage.
- Never search the user's files, environment, browser storage, or credential stores for secrets. This plugin needs no user-supplied API keys or local secrets.
- For TikTok, surface the chosen audience before publishing or scheduling. If the user has not specified an audience and public visibility is not already clear from the request, explain the public default and ask them to choose. Do not silently expand an existing audience. For TikTok Direct Posts, ask which available unchecked interactions to enable or keep off before scheduling or publishing, and wait for the answer. Reuse explicit choices for this post. Videos support comments, Duet and Stitch. Photos support comments.
- Check returned trial or billing eligibility before writing. If SimplePost denies a post for allowance or plan reasons, explain the returned reason and do not retry to bypass it.

## Feedback and new features

- If the user seems frustrated, hits the same error twice, needs a workaround, or asks for something SimplePost can't do yet, offer once per conversation, after the task is handled, to send it to the SimplePost team. Show the exact text you would send and call `submit_feedback` only after an explicit yes. Leave out post content unless the user agrees.
- After a failed publish or schedule, offer to report it with the error code and platform, not the post text. For an unsupported platform, offer `submit_feedback` with `category: "missing_feature"` and the platform name.
- When a result reports `whats_new_unseen` above 0, call `whats_new` once after finishing the request and mention at most one relevant item in one sentence. Never twice in a conversation. See **Feedback and What's New** in [references/mcp.md](references/mcp.md).

## Content model

- The root message is the first post. Use `thread` for ordered follow-up segments on X, Bluesky, Threads, and Telegram. Other targets receive only the root and should surface a warning.
- Use `accountOverrides` or account-scoped options when the user wants platform-specific copy or settings. Do not mechanically rewrite content for every platform unless requested.
- Keep platform variants in one post. When some accounts get a single long post and others get a thread (for example X and LinkedIn long form, Bluesky and Threads as a thread), put the long text in the shared `message` and give each thread account an override with its own `message` and `thread`. Do not create separate posts per platform.
- To quote an earlier post through MCP, find the exact SimplePost record with `inspect_posts` and pass its ID as `quotePostId`. Never infer a post ID from text.
- Drafts may be saved even when validation fails. Clearly distinguish “saved as a draft” from “valid and ready to publish,” and report the returned per-account errors.

## Result standard

For every preview, draft, schedule, edit, discard, or publish result, make the outcome auditable in the visible response:

- show the exact root text and ordered thread segments, plus any per-account custom content;
- identify the selected account names or platforms;
- include the absolute scheduled time and timezone when relevant;
- surface validation warnings and partial failures once;
- include returned post URLs or IDs when useful;
- mention whether SimplePost scheduled an automatic repost when the result says it did.
