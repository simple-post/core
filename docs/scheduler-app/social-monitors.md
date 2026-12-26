# Social Inbox monitors

Apply the social monitor migration, then grant Social Inbox and `ENGAGEMENT_ADVANCED` to both the owner and the operator. A grant limited to some platforms covers only those. Without it the section, API route and tools do not appear. Use the Monitors section to search, save, pause or delete a query. Saved searches run through the scheduler dispatch job. Searches sample one page and can miss posts between checks. The inbox shows at most 100 recent matches across eligible accounts. Duplicate results for the same account and post share a single reply attempt.

| Platform  | Setup and behavior                                                                                                                                                                        |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| THREADS   | Reconnect with inbox permissions including threads_keyword_search. Search by phrase and reply directly.                                                                                   |
| INSTAGRAM | Use Facebook Login for Instagram with approved public hashtag access. Search one hashtag and open Instagram to comment. The local budget is 30 distinct tags per profile over seven days. |
| BLUESKY   | Search public posts and reply under the original conversation root.                                                                                                                       |
| YOUTUBE   | Search videos and comment in the web app. Allow at least six hours between automated searches and monitor provider quota.                                                                 |
| FOREM     | Search DEV articles by tag and open the article to comment.                                                                                                                               |
| X         | Confirm each paid search for up to ten results. Open X to respond. Scheduled X searches are disabled.                                                                                     |

Before rollout, test a disabled account and workspace switch, reconnect a tester, search for a known post, save a monitor and verify one dispatch. Confirm a repeat search preserves read and dismissal state. For a direct reply, confirm the destination on the provider before retrying an uncertain delivery. Revoke the grant and verify access is removed. No automatic replies are sent.

## Public Threads lookups

Enable Threads for Social Inbox and ENGAGEMENT_ADVANCED, then reconnect and consent to `threads_profile_discovery`. Meta determines which public accounts and posts the app can read.

Use the read-only MCP tool `lookup_threads` with `posts:read` and a Threads `accountId` from `list_social_monitors`. The same parameters work as query parameters on `GET /api/v1/social/monitors`. Use `workspaceId` in MCP or `workspace` over HTTP for a team connection.

| Action    | Input                         | Result                                                                       |
| --------- | ----------------------------- | ---------------------------------------------------------------------------- |
| `profile` | `username` such as `@threads` | Public profile for the exact handle                                          |
| `posts`   | `username`, optional `after`  | Up to 25 posts with `postId`, permalink and text, plus a continuation cursor |
| `resolve` | `permalink`, optional `after` | A verified `postId` string when the author's public posts include the link   |

For example, pass `{"accountId":"ACCOUNT_ID","action":"resolve","permalink":"https://www.threads.com/@threads/post/DWjTI0cgH5O/"}`. Legacy threads.net links also work. Include the author's `username` for a `/t/` short link.

Each resolution checks up to three pages. If `found` is false and `after` is present, repeat the request with that cursor. If the cursor is null, Meta returned no further matches to check. Posts excluded from the author's public feed may be unavailable even if they open in a browser. Keep IDs as strings. A match does not establish permission to reply. These calls never publish or save a monitor.
