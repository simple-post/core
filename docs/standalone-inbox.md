# Standalone HTTP Inbox

The scheduler stores its Inbox and serves it under `/api/v1/social`. The standalone HTTP server has no database. Its authenticated Inbox requests work on one native post and page at a time. Use the same server API key as for posting and analytics. Provider credentials stay in the configured account.

| POST path | JSON body |
| --- | --- |
| `/api/v1/inbox/list` | `accountId`, native `postId`, optional `cursor` and `limit` (1–100) |
| `/api/v1/inbox/reply` | Same page parameters plus `itemId` from the comment's `nativeId` and `text` |
| `/api/v1/inbox/like` | Same page parameters plus `itemId` |

A successful list returns `{ok:true, data:{data:[...], nextCursor?, coverage?}}`. Keep paging while there is a cursor, even when a filtered page is empty. Check each item's `canReply` and `canLike` before showing an action. Actions retrieve that page again to look up trusted provider references. If the item moved, list again before acting.

Invalid input or an unsupported account returns HTTP 400. Provider failures return `{ok:false, error:{code,message}}`. Honor rate limits. An uncertain reply may already exist. Reconcile it in the provider before retrying. Use the scheduler for durable idempotency, team permissions, background refresh and reply history.
