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

Enable Threads for Social Inbox and ENGAGEMENT_ADVANCED. A live profile lookup requires reconnecting and consenting to `threads_profile_discovery`. Cached matches require no additional Meta scope. Meta determines which public accounts and posts the app can read.

Use the read-only MCP tool `lookup_threads` with `posts:read` and a Threads `accountId` from `list_social_monitors`. The same parameters work as query parameters on `GET /api/v1/social/monitors`. Use `workspaceId` in MCP or `workspace` over HTTP for a team connection.

| Action    | Input                                        | Result                                                                       |
| --------- | -------------------------------------------- | ---------------------------------------------------------------------------- |
| `profile` | `username` such as `@threads`                | Public profile for the exact handle                                          |
| `posts`   | `username`, optional `after`                 | Up to 50 posts with `postId`, permalink and text, plus a continuation cursor |
| `resolve` | `permalink`, optional `after` and `maxPages` | A provider-issued `postId` string on an exact match                          |

For example, pass `{"accountId":"ACCOUNT_ID","action":"resolve","permalink":"https://www.threads.com/@threads/post/DWjTI0cgH5O/"}`. Legacy threads.net links also work. Include the author's `username` for a `/t/` short link.

Resolution first checks the selected connection's undismissed monitor matches, inbox items and successful publishing or import records, including thread segments. A cached match returns identity fields only. Check `source` for `monitor`, `inbox`, `history`, or `profile_posts`. Only the last source is a live read. Neither a cached nor a live match guarantees permission to reply.

On a cache miss the resolver requests 50 posts per page from Meta. It checks up to 10 pages by default. Pass `maxPages` from 1 to 20 to change this. Each request has a ten-second timeout within a 20-second overall provider budget. Short pages, provider access and timeouts can reduce coverage. Keep numeric IDs as strings. Lookup never replies or saves a monitor.

| Reason when `found` is false                             | What to do                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `page_limit`                                             | Continue with the same permalink and the returned `after` cursor.              |
| `not_found`                                              | Meta exhausted the visible feed. A link may still work in a browser.           |
| `missing_permission` or `reconnect_required`             | Reconnect the selected account for live discovery.                             |
| `provider_restricted`                                    | Check app and profile eligibility.                                             |
| `rate_limited` or `timeout`                              | Wait before retrying. Reuse `after` if present to resume from the failed page. |
| `invalid_cursor`, `invalid_response` or `provider_error` | Inspect the provider integration. Avoid automatic retries.                     |

Invalid links and missing authors on short links fail validation. Keyword search remains a separate operation via `manage_social_monitor`. It returns up to 20 posts per search.

### Monitor provider use

The hosted scheduler records a `threads_lookup` event per authorized lookup. Properties include source, outcome, reason, duration, request count, posts checked and page budget. They exclude usernames, permalinks, post IDs, text and cursors. The report below includes internal users, who are flagged in the event properties. Use it to compare misses and rate limits with the number of requests made.

```sql
SELECT channel, properties->>'method' AS action, properties->>'source' AS source,
       properties->>'reason' AS reason, count(*) AS lookups,
       sum((properties->>'requests')::int) AS provider_requests,
       avg((properties->>'postsChecked')::int) AS mean_posts_checked,
       percentile_disc(0.95) WITHIN GROUP (ORDER BY (properties->>'durationMs')::int) AS p95_ms
FROM funnel_event
WHERE kind = 'threads_lookup' AND "occurredAt" >= now() - interval '24 hours'
GROUP BY 1, 2, 3, 4
ORDER BY provider_requests DESC;
```

### Empty searches and reconnects

An empty Threads search includes `searchInfo`. The reason `empty_provider_response` means Meta returned no rows. The reason `filtered_locally` means SimplePost received rows but none were usable or visible. Neither proves that a keyword has no public matches. Before [Meta approves keyword search](https://developers.facebook.com/docs/threads/keyword-search), tester searches cover only the connected profile's own posts. Test with a distinctive word from a recent post on that account.

Use **Reconnect** to renew permissions while keeping analytics history and Inbox records. Removing a personal Threads connection clears those caches. When the same owner adds the same Threads identity again, SimplePost reattaches completed SimplePost publications saved at disconnect and queues fresh analytics reads. It compares provider IDs, so a change of handle is safe. Drafts, scheduled actions, imported posts and workspace deliveries are excluded. History detached before this change requires separate verification.
