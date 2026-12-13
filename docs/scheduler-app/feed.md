# Feed (private pilot)

The Feed shows posts by other people, one at a time, oldest first. Agents fill
it through MCP; the user reads it at `/feed` in the web app, likes or comments,
and swipes (or uses the arrow keys) to move on.

## Access

`Feature.FEED` is a private pilot. It needs an individual `user_feature` grant
even when listed in `GLOBAL_FEATURES`. After the migration is deployed, grant
it to the pilot account with:

```sh
psql "$DATABASE_URL" -v pilot_email='<pilot account email>' -f scheduler/scripts/grant-feed-pilot.sql
```

Wait until every Scheduler instance runs the new build before granting access.
The grant script requires a verified email and refuses to add a second pilot.
To roll back, stop the automation and revoke the FEED grant before starting
older builds. Leave the additive migration in place.

The Feed is personal. It is hidden in team workspaces and from team-only MCP
connections. Browser writes use the dashboard's origin checks. Likes and
comments also require active subscription or trial access on hosted instances.

## Adding posts (MCP)

- `add_feed_post` (`posts:write`) stores one post with everything the preview
  needs: platform, author, full text, media URLs, `publishedAt`, the
  conversation it replies to (`replyTo`, oldest first), a quoted post and the
  author's own thread continuation. Re-adding the same post is ignored; the
  key is the platform post ID, then the URL, then `dedupeKey`, then a content
  hash. For X, the post ID is read from a status URL when `postId` is omitted.
- `get_feed_status` (`posts:read`) returns the unread count, the number stored
  and the newest stored `publishedAt`, so an automation can decide what to add.

Media and avatars are loaded from the supplied URLs in the user's browser.

## Reading position

Each post has a `seenAt`. The reader starts at the oldest unseen post, and
moving past a post marks it seen, so closing and reopening the app resumes in
the same place. Refreshing or reopening the viewer picks up older arrivals.
If a progress write fails, the viewer reloads the server position. The 20 most
recently seen posts stay reachable by moving back. The nav badge and the page
header show the unread count.

On phones, swipe up for the next thread or down for the previous one. If a
post overflows, tap **Read more** to scroll within it. Paging stays off even at either end of the
thread. Tap **× Done** to return to swiping on that same post. The top bar keeps the like and reply actions available while
reading. Swiping is paused while composing a reply.

## Likes and comments

The app acts as one of the user's personal connected accounts on the post's
platform. The viewer selects the oldest one by default and offers a picker
when there are several. Each action must include the selected account ID.
The X like button is disabled for connections without `like.write`. The
current OAuth flow requests this permission through X Social Inbox access.

| Platform | Like | Comment | Needs |
| --- | --- | --- | --- |
| X | yes | yes | `postId`; likes need the `like.write` scope |
| Bluesky | yes | yes | `postId` (at:// URI); comments need `bluesky.cid` and, for replies, the root URI and CID |
| Threads | no | yes | `postId` |
| Others | no | no | Open the post on the platform |

Each post accepts one comment. Only definite failures can be retried. After
90 seconds a pending send appears as uncertain. Check the platform directly,
as the viewer keeps resubmission disabled. Platforms can still refuse
replies to posts by people who have not interacted with the account.
