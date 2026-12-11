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

The Feed is personal: it is hidden in team workspaces and from team-only MCP
connections.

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
the same place. A post that arrives late with an older timestamp still appears
next. The 20 most recently seen posts stay reachable by moving back. The nav
badge and the page header show the unread count.

## Likes and comments

The app acts as one of the user's personal connected accounts on the post's
platform (the oldest one by default; a picker appears when there are several).

| Platform | Like | Comment | Needs |
| --- | --- | --- | --- |
| X | yes | yes | `postId`; likes need the `like.write` scope |
| Bluesky | yes | yes | `postId` (at:// URI); comments need `bluesky.cid` and, for replies, the root URI and CID |
| Threads | no | yes | `postId` |
| Others | no | no | Open the post on the platform |

Each post accepts one comment. Failed attempts can be retried; an uncertain
result must be checked on the platform first. Platforms can still refuse
replies to posts by people who have not interacted with the account.
