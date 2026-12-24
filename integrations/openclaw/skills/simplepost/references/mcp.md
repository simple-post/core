# SimplePost MCP

Use MCP when an AI assistant should publish, schedule, draft, validate, inspect, edit, or discard posts through accounts connected in SimplePost.

## Setup

Hosted SimplePost exposes MCP at:

```text
https://app.simplepost.social/mcp
```

Self-hosted Scheduler deployments use `https://YOUR-SCHEDULER-DOMAIN/mcp`.

Claude Code:

```bash
claude mcp add --transport http simplepost https://app.simplepost.social/mcp
```

Cursor-style MCP config:

```json
{
  "mcpServers": {
    "simplepost": {
      "type": "http",
      "url": "https://app.simplepost.social/mcp"
    }
  }
}
```

Clients with OAuth support should open the Scheduler authorization flow. Never ask the user to paste an access token into chat or read credentials from their machine. If the client cannot complete remote MCP OAuth, report the connection problem; do not bypass it with a credential from another interface.

## Create and export a photo video

1. Call `create_photo_video` with 2–12 ordered registered photo attachments or authorized direct photo links. Reuse its request key if the same call times out. Source photos and rendered videos use temporary managed media URLs. Follow the media handling guidance below before importing sensitive photos.
2. Creation opens the standalone editor in clients that support MCP Apps. Call `show_photo_video_editor` without an ID to let the user choose photos, or pass an existing ID to reopen a project. For conversational edits, read the current project with `get_photo_video` and call `update_photo_video` with its exact revision and the requested settings. Keep using the same project as the visual editor.
3. Call `render_photo_video` with the current project ID and revision. Use `get_photo_video` to check the result after the render has had time to run. When ready, return the MP4 download and the optional SimplePost composer link. The server renders depth-based parallax by default, with still, pan, and zoom also available. Music and recorded voiceover can be uploaded from the editor.
4. For a requested schedule or publication, use the normal posting tools if the user's account is eligible. Keep the download available when publishing needs a plan. Photo-only rendering works after the trial without connecting a social account.

## Tool Workflow

1. Call `list_accounts` first. Use returned `accountId` values; never invent them. Check `trialAllowance` before a write; allowance is shared by accounts on the same platform, while drafts do not consume it.
2. If media is needed and the user provided a public URL, pass it directly in `media`.
3. If the client exposes an attached/generated file as a tool file parameter, call `upload_media` and use the returned URL.
4. Call `create_post` with `postingMode: "now"`, `"schedule"`, or `"draft"` only when the user has explicitly authorized that action and the exact accounts, content, media, timing, and audience are established. Otherwise show the proposed action and ask for approval. A draft or preview request never authorizes publishing. Always send a new unique `idempotencyKey` for a new intended post, and reuse it for retries of that same post.
5. Use `preview_post` for a text and structured-data preflight. Use `show_post_preview` when the user asks to see the rendered post; it provides MCP Apps UI plus a text fallback.
6. Use `validate_post` only when the user asks to validate, check, test, or troubleshoot a draft without creating anything.
7. Use `inspect_posts` to list or inspect drafts, scheduled posts, posted posts, or failed posts.
8. Use `update_scheduled_post` only for drafts or future scheduled posts.
9. Use `discard_scheduled_post` only for drafts or future scheduled posts. It cannot undo already published social posts.
10. After creating or updating a draft or scheduled post, call `show_post_preview` with the returned post ID.
11. Use `get_schedule` for a text or structured-data schedule and `show_schedule` for MCP Apps calendar UI. Use `inspect_posts` for post searches or exact post lookup.
12. When quoting an earlier post, find the exact record with `inspect_posts` and pass its `id` as `quotePostId`. If the source is scheduled, schedule the quote after it.
13. For performance questions, use `get_analytics_summary` (a period such as `last_24h`, `last_7d`, `this_month`, `last_year`, or `from`/`to`, with comparison to the previous period, platform breakdown, top posts, best posting times and follower growth), `list_post_analytics` (rank posts by any metric), `get_post_analytics` (exact post IDs), and `get_account_analytics` (followers and analytics availability). Pass the user's `timeZone`.

Do not call tools for actions SimplePost cannot perform. For adding a social account, use `list_accounts` or the workspace to return its `connectionLinks` URL unchanged, then refresh accounts when the user returns from browser authorization. Disconnection and reauthorization of existing accounts happen in the web app. Already-published social posts must be edited or deleted on the destination platform.

## Naming contract

- `list_*`: enumerate collections.
- `get_*`: retrieve text and structured data without UI.
- `validate_*`: check without saving or publishing a post; supplied media can still be imported into managed storage.
- `preview_*`: compute a preflight without saving or publishing a post or showing UI; supplied media can still be imported into managed storage.
- `show_*`: render MCP Apps UI with a text fallback.
- `create_*`, `update_*`, `discard_*`, `upload_*`: mutate stored or external state.

The same remote MCP endpoint and shared MCP Apps metadata work in ChatGPT and Claude. Clients without MCP Apps support still receive the text and structured result.

## Scheduling

For scheduled posts, pass a future ISO 8601 datetime with timezone:

```json
{
  "postingMode": "schedule",
  "scheduledFor": "2026-05-12T09:00:00+02:00"
}
```

Never pass date-only strings or naive local times. Resolve "tomorrow at 9" using the user's timezone before calling the tool.

## Threads Paid Partnership label

Use this workflow when the user requires Threads' native Paid Partnership label. SimplePost drafts and previews still work. Publish or schedule the labeled Threads target through Threads itself. Keep ordinary SimplePost publishing for other requested targets and report their outcomes separately.

1. Reuse the user's exact caption, links, media, target profile, and requested time and timezone. If the user refers to a SimplePost draft or schedule, retrieve that record with `inspect_posts` and use its Threads-specific overrides. Preview or draft requests end with a preview or draft.
2. Use the client's browser controls to open [Threads](https://www.threads.com/) in the user's signed-in session. Verify the active handle matches the requested profile. If browser control, sign-in, or the correct profile is unavailable, explain which step needs the user and point them to the [Threads app instructions](https://help.instagram.com/2467529163409127/).
3. In the Threads composer, add the exact text and attachments. Open **Options → Mark as paid partnership** and verify the control is on. Preserve any requested brand mention. If this profile lacks the label, Threads requires a brand the user did not provide, or the requested scheduling option is unavailable with the label enabled, stop before submission and explain the blocker. A caption disclosure or Instagram cross-post does not apply the native Threads label.
4. For scheduled posts, verify the account, date, time, and timezone in Threads before submitting. Use SimplePost's `create_post` in draft mode only if a SimplePost copy is needed. Before submitting in Threads, check for an existing matching schedule when moving an existing post or resuming an uncertain attempt. If the same delivery is still queued in SimplePost, resolve it before creating a Threads schedule and preserve other platform targets.
5. For a Personal schedule, choose a stable key for the calendar entry before submitting. Submit once and read back the matching scheduled entry from Threads, or the live post for immediate publication. Report the confirmed outcome, profile, and scheduled time and timezone or live permalink. Distinguish a label observed in the composer from a label visible on the scheduled or live post. After a timeout or ambiguous result, check Threads before retrying. If the outcome remains uncertain, report it and stop.
6. After confirming a scheduled entry, pass the explicitly selected team workspaceId or omit it for Personal. To record the entry, call `record_threads_schedule` with its exact caption, profile handle, scheduled time (including offset), and one stable idempotency key. Supply the verified post permalink if Threads exposes one. Otherwise omit it so the placeholder links to the profile. If recording fails, retry only the marker with the same key. Report both outcomes. Never record a placeholder for a draft, an immediate publication or an unconfirmed schedule.

## Finding people and Pages to tag

Call `lookup_mention_candidates` for the chosen publishing account. Use its ID from `list_accounts` for Personal or `get_workspace_connections` for a team, along with the same `workspaceId`. For an ambiguous search, show the matching names and handles and let the user choose. Reuse the chosen value when editing, scheduling, and publishing.

| Platform | Lookup | Value in `accountOptions[accountId]` |
| --- | --- | --- |
| X media tag | Use `exact` with the handle. Only use `search` when the user explicitly asks for a name search. The standard X price is $0.01 per user returned, up to $0.05 for one name search. Caption mentions use the handle directly. | Add the returned `id` to `taggedUserIds`. |
| LinkedIn text mention | For a Page with follower lookup, use `search` for a name or `exact` for a follower’s profile URL. Ask for the exact display name if the URL resolves without a name. | Add `{name, urn: id}` to `linkedinMentions` and include the exact name once in the post text. |
| Facebook Page mention | Use `search` for the Page name if Page lookup is available. A Facebook photo tag for a person requires a known eligible Facebook user ID. | Add `{name, pageId: id}` to `facebookMentions` and include the Page name once in the post text. |
| Instagram media tag or collaborator | Use a known username directly. To verify a professional account, eligible connections support `exact` lookup by handle. A public personal username can still be tagged if lookup returns no match. | Use the username without `@` in `instagramTags[].username` or `collaborators[]`. |

## Media

Uploads and imported media use public URLs that are internet-accessible to anyone with the URL; a saved draft does not make its media private. Explain this and obtain approval before exposing private, sensitive, or embargoed assets. `upload_media`, and validation or preview with media, can store files even when no post is saved or published. For a read-only smoke test, use text only and do not upload or supply media URLs.

MCP media items are:

```json
{ "type": "image", "url": "https://cdn.example.com/image.jpg" }
```

Videos may include `thumbnailUrl`. Some platforms require media: Instagram needs at least one image or video, and YouTube needs a video.

SimplePost imports a public media URL into managed storage before saving or publishing. If `validate_post` or `preview_post` returns `fittedMedia`, pass those returned items to `create_post` so the checked bytes are reused instead of importing the source twice. Preserve `filename`, `size`, `durationSec`, and `thumbnailUrl` returned by `upload_media`.

Use `upload_media.file` only for a structured file parameter registered by the current chat client. Never construct one from a filename, displayed path, file ID, base64 data, or an earlier message. If the reference is unavailable and the media has a public URL, retry once with `upload_media.url`; otherwise ask the user to reattach the file or provide a public URL.

## Per-account content

One post can carry different content per account through `accountOverrides`, keyed by connected account ID. Each override may set `message`, `media`, and `thread`; omitted fields fall back to the shared value, and `thread: []` means no follow-ups for that account. It works on `validate_post`, `preview_post`, `show_post_preview`, `create_post`, and `update_scheduled_post`.

A long post on X and LinkedIn with a thread on Bluesky and Threads is one `create_post` call, not two:

```json
{
  "message": "<long post for X and LinkedIn>",
  "accountIds": ["X_ID", "LINKEDIN_ID", "BLUESKY_ID", "THREADS_ID"],
  "accountOverrides": {
    "BLUESKY_ID": { "message": "<part 1>", "thread": [{ "message": "<part 2>" }] },
    "THREADS_ID": { "message": "<part 1>", "thread": [{ "message": "<part 2>" }] }
  }
}
```

On `update_scheduled_post`, a supplied `accountOverrides` replaces the whole map, and `null` clears it. `inspect_posts` returns each post's `accountOverrides`, so read them before editing.

## Result Handling

For immediate publishing, inspect:

- `summary.overallSuccess`
- `postingResults[].success`
- `postingResults[].message` and `error`
- `postingResults[].threadResults` for threads

For every created or updated post, also inspect:

- `validation.isValid`, errors, and warnings
- `post.repostEnabled`, `post.repostDueAt`, and `post.repostStatus`

Always show the exact content that was previewed, created, scheduled, drafted, edited, or discarded, including each account's custom content.

Drafts are saved even when `validation.isValid` is false. Report that the draft was saved and separately list what must be fixed before publishing. Do not present a saved invalid draft as ready to publish.

An immediate publish can take minutes. If a call times out or its result is uncertain, retry only with the same idempotency key and unchanged content. Never retry with a new key, because that can create a duplicate post.

`inspect_posts` includes cached engagement totals for posted posts. For fresh and detailed numbers use the analytics tools. Each result reports a `status` per account (`ok`, `pending`, `missing_permission`, `unsupported`, …); a missing metric means the platform does not report it, never zero. When `reconnectRecommended` is true or a notice asks for it, tell the user to reconnect that account in the SimplePost web app to unlock more analytics. `mode: "activity"` reports what all posts gained during the period and is approximate.

## Feedback and What's New

- **Feedback:** If the user seems frustrated, hits the same error twice, needs a workaround, or asks for something SimplePost can't do yet (for example an unsupported platform), offer once per conversation, after the task is handled: "Want me to send this to the SimplePost team as feedback? Here's what I'd send: …". Show the exact draft. Call `submit_feedback` only after an explicit yes, with `category`, the approved `message` (up to 2,000 characters) and, when they apply, `context.tool`, `context.error_code` and `context.platform`. Leave out post content unless the user agrees; then set `include_content: true` and pass it as `post_content`.
- After a failed publish or schedule, offer to report it with the returned error code and platform, never the post text.
- When the user asks for a platform SimplePost does not support, offer `submit_feedback` with `category: "missing_feature"` and the platform name in the message and `context.platform`.
- `submit_feedback` needs the `posts:write` scope and accepts five messages per hour per user.
- **What's New:** `list_accounts` returns `whats_new_unseen`. When it is above 0, call `whats_new` once and mention at most one relevant item in one sentence, after finishing the user's request. Never before the task is done, never twice in a conversation. `whats_new` returns each new feature's `agentHint` and marks the items as seen for agents.

## TikTok privacy

TikTok posts through MCP default to public (`PUBLIC_TO_EVERYONE`) when privacy is omitted. The default is applied server-side only to TikTok targets and is preserved when saving drafts, scheduling, and publishing. Before publishing or scheduling, surface the selected audience. If the user has not chosen an audience and public visibility is not already clear from their request, explain that the default is public and ask them to choose. Do not change or broaden the audience without permission.

Override the audience through `accountOptions`, keyed by the connected account ID:

```json
{
  "accountOptions": {
    "TIKTOK_ACCOUNT_ID": { "privacyLevel": "SELF_ONLY" }
  }
}
```

Supported values are `PUBLIC_TO_EVERYONE` (everyone), `MUTUAL_FOLLOW_FRIENDS` (mutual friends), `FOLLOWER_OF_CREATOR` (followers), and `SELF_ONLY` (only me). Explicit privacy and legacy `visibility` choices take precedence over the default. Existing choices are preserved when editing without replacement settings. Creation and inspection results include `accountOptions`.

TikTok enforces the creator's available audiences at publishing time. If public or another requested audience is unavailable, surface the error and call `get_tiktok_creator_info` to inspect supported choices and posting restrictions. Ask for an alternative; never silently fall back to a different audience.

`postingMode: "draft"` saves a SimplePost draft without publishing. The separate TikTok inbox option, `accountOptions[accountId].publishMode: "draft"`, bypasses the direct-post privacy default. TikTok comments, Duet and Stitch start unchecked. Before publishing or scheduling a TikTok video Direct Post, explicitly ask which available unchecked interactions to enable or whether to keep them off. Name the undecided options and wait for the user's answer. Honor choices already made for this post, including an explicit choice to keep all off. For a photo Direct Post, ask only about comments. Example: “Comments, Duet and Stitch are off for this TikTok video. Which would you like to enable, or should I leave all three off?” Set only the allowed choices the user enables to true in the TikTok account options. Drafts and TikTok inbox uploads can proceed without this question.

## TikTok photo carousels, music and inbox upload

TikTok supports 1–35 JPEG/WebP photos in the root `media` array, in order. Do not mix images and videos. Use `upload_media` to host attachments on SimplePost's media storage (its domain/prefix must be verified with TikTok); photos need public HTTPS URLs without redirects. Maximum 20 MB per image and 1080p.

Use the same account-scoped options in `create_post`, `preview_post`, `validate_post` and `update_scheduled_post`:

- `autoAddMusic: true`: TikTok selects recommended music for a photo Direct Post.
- `publishMode: "draft"`: upload to TikTok inbox to add music, edit and publish manually. Omit `autoAddMusic` or set false. This does not directly publish.
- `photoCoverIndex`: zero-based cover image index (default 0).
- `title`: up to 90 characters for photos; `description`: up to 4000, defaults to `message`.

For inbox upload **now**, set top-level `postingMode: "now"` and `accountOptions[accountId].publishMode: "draft"`. Top-level `postingMode: "draft"` only saves a SimplePost draft and performs no TikTok upload. `postingMode: "schedule"` schedules the selected TikTok operation. Return the result message to the user: inbox uploads require opening the TikTok notification to finish publishing. A specific song cannot be selected through the photo API.
