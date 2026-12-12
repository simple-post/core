# Lemmy

One connection pairs a Lemmy account with one community. All requests go directly to the account’s home server, including when you publish to a community on another server. SimplePost uses the [Lemmy REST API](https://join-lemmy.org/docs/contributors/04-api.html), supporting [0.19.x with API v3](https://github.com/LemmyNet/lemmy-js-client/tree/release/v0.19/src) and [1.0 with API v4](https://join-lemmy.org/docs/contributors/09-api-v4.html). The [v4 client](https://github.com/LemmyNet/lemmy-js-client/tree/main/src) is still evolving. Earlier versions and other software that emulates Lemmy are outside this integration.

## Connect a community

1. In Accounts, choose Lemmy and enter the **home server where you log in**, such as `https://lemmy.ml`. Check the domain before entering secrets. SimplePost requires a public HTTPS origin on the default port. It blocks private network addresses, redirects and subpath installs.
2. Enter `news` for a local community or `!news@elsewhere.example` for a federated one. The community must already be visible through your home server. If it is missing, find it there first. Each additional destination requires its own connection.
3. Enter your username, password and optional two-factor code, or paste a valid session token (JWT). The password and code are used only for sign-in. **The saved token grants account-wide access.** Consider a dedicated account. Revoke sessions on your home server when retiring access, and reconnect if your session expires.

For self-hosted builds include `lemmy` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS`. The scheduler’s `POST /api/connect/lemmy` accepts `instanceUrl`, `community` and either `accessToken` or `username`, `password` and optional `totp`. The connected profile records the local person ID and the community ID on that same server. SimplePost rechecks both and the community’s original domain before publishing or acting on a comment.

## Publish

Write Markdown in the message, up to 50,000 characters. Supply a one-line `title` of 3–200 characters or use the first nonblank line. The full message remains in the body. Set `sensitive` to flag NSFW content. An NSFW community always sets that flag. Community visibility, moderation, instance limits and federation rules apply.

Include an optional public HTTP(S) `link` with a domain name and no credentials (up to 2,000 characters) **or** one JPEG, PNG, GIF or WebP attachment up to 20 MiB. Use `altText` with an image, up to 1,500 characters. For video, supply a link. The image is uploaded to your home server first. An uploaded file may remain there if the post fails. Drafts and scheduled posts stay in SimplePost until publication. If the result is uncertain, check the community before resubmitting.

Find the connected account ID with `GET /api/v1/accounts` or MCP `list_accounts`. The scheduler’s `POST /api/v1/posts` and MCP `validate_post`, `preview_post` and `create_post` share account options. This example saves a draft.

```json
{
  "postingMode": "draft",
  "message": "Here is the route map for the spring ride.",
  "accountIds": ["ACCOUNT_ID"],
  "accountOptions": {
    "ACCOUNT_ID": { "title": "Spring route map", "link": "https://example.org/map" }
  }
}
```

## Analytics and Inbox

[Post analytics](../post-analytics/README.md) include upvotes as likes and the comment count. Platform metrics also expose the score and downvotes when provided. Account metrics report the author’s posts and comments across all communities. Counts reflect the home server’s view and can lag federation. Lemmy does not report impressions or reach. In MCP use `get_post_analytics` and `get_account_analytics`.

[Inbox](../scheduler-app/social-inbox.md) reads visible comments and nested replies on tracked posts by the connected author in the selected community. You can reply to an unlocked comment and upvote other people’s comments where allowed. Private messages are excluded. In MCP use `refresh_inbox`, `list_inbox_items`, `reply_to_inbox_item` and `like_inbox_item`. Hosted REST uses the same `lemmy` filter under `/api/v1/social`.

## CLI, SDK and standalone API

Use the connected scheduler for Inbox and team analytics. To publish immediately from the CLI, choose the scheduler account after running `simplepost connect`.

```sh
simplepost post --app-account-id ACCOUNT_ID --text "Here is the spring route." --lemmy-title "Spring ride" --lemmy-link "https://example.org/map"
simplepost analytics --platform lemmy
simplepost inbox refresh --platform lemmy
simplepost inbox list --platform lemmy
simplepost inbox reply ITEM_ID --text "Thanks for checking!" --idempotency-key UNIQUE_REPLY_KEY
simplepost inbox like ITEM_ID
```

For direct CLI publishing, enter the secret interactively. Use `--lemmy-sensitive` when needed.

```sh
simplepost account add lemmy --instance-url https://home.example --community news@elsewhere.example --alias news
simplepost post --account lemmy:news --text "This is the updated route." --image route.png --lemmy-alt-text "Map of the spring ride"
simplepost analytics post --account lemmy:news --post-id POST_ID
```

SDK users can exchange credentials with `loginLemmy`, then use `verifyLemmyConnection` to obtain the verified destination metadata. Put `instanceUrl`, `community` and `accessToken` in `options.lemmy.credentials` or set `LEMMY_INSTANCE_URL`, `LEMMY_COMMUNITY` and `LEMMY_ACCESS_TOKEN`. Supply numeric `personId` and `communityId` from the verified metadata to pin both identities. The standalone server uses the same credentials on its configured account. [Stateless Inbox](../standalone-inbox.md) uses the numeric post ID on the home server, as a string, and the returned comment ID, for example `comment:42`.
