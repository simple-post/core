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
