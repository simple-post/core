# GitHub Discussions

A SimplePost destination represents one public repository, one discussion category and one GitHub user. Use it for release notes, project announcements and community questions. The integration uses [GitHub's GraphQL Discussions API](https://docs.github.com/en/graphql/reference/discussions). It never writes issues, commits or repository files.

## Connect

Enable Discussions in the repository. Open its category page. For an address ending in `/owner/project/discussions/categories/announcements`, enter `owner/project` as the repository and `announcements` as the category slug. In SimplePost, select **Accounts → GitHub Discussions** and authorize the GitHub App. The app must be installed on that repository. Announcements may require maintainer privileges. A user who can read a category might still be denied a write.

Self-hosted installations need a GitHub App with **Discussions read and write** and repository metadata access. Enable user authorization. Register `https://<scheduler-host>/api/connect/callback/github` as the callback. Configure `GITHUB_DISCUSSIONS_CLIENT_ID` and `GITHUB_DISCUSSIONS_CLIENT_SECRET`. Include `github` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS` before building. The server uses [user authorization with PKCE](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) and [rotating refresh tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens).

For a local CLI connection use a fine-grained token limited to the intended repository with Discussions read and write. Enter it at the secret prompt. Local tokens must be renewed by their owner when they expire.

```sh
simplepost account add github --repository owner/project --discussion-category announcements --alias news
simplepost post --account github:news --github-title "New export tools" --text "The new CSV export is now available."
simplepost analytics post --account github:news --post-id DISCUSSION_NODE_ID
```

The SDK and standalone API use `{ accessToken, repository, category }` as the credentials. Environment equivalents are `GITHUB_DISCUSSIONS_ACCESS_TOKEN`, `GITHUB_DISCUSSIONS_REPOSITORY` and `GITHUB_DISCUSSIONS_CATEGORY`. The web and CLI connections also save verified repository, category and actor IDs to reject changed destinations.

## Publish and follow up

Use GitHub Markdown. The title defaults to the first nonempty line. Attachments are rejected because [CreateDiscussionInput](https://docs.github.com/en/graphql/reference/input-objects#creatediscussioninput) has no upload field. Link to durable public assets in the Markdown body. Normal GitHub notifications, including mentions, apply.

The web app, hosted CLI (`--app-account-id`), REST `POST /api/v1/posts` and MCP `create_post` use the same connected account. For example, replace the SimplePost account ID in this draft.

```json
{"accountIds":["ACCOUNT_ID"],"postingMode":"draft","message":"Community update","accountOptions":{"ACCOUNT_ID":{"title":"November release"}}}
```

Analytics use the opaque discussion node ID returned at publication. The URL's discussion number is different. Post analytics report top-level comments and thumbs-up reactions, with upvotes kept separately. Account followers are repository watchers. Post totals cover the entire repository. Stars are a separate metric.

[Inbox](../scheduler-app/social-inbox.md) reads visible top-level comments and nested replies on the connected user's tracked discussions. Replies to a nested item go to its parent thread, while a thumbs-up targets the selected comment. The adapter rechecks the discussion, category and comment before writes. Views, private repositories, polls and private messages are outside this integration.

Hosted CLI commands include `simplepost inbox refresh --platform github` and `simplepost inbox list --platform github`. In MCP use `list_accounts`, `validate_post`, `get_post_analytics`, `get_account_analytics`, `refresh_inbox`, `list_inbox_items`, `reply_to_inbox_item` and `like_inbox_item`. The same operations are exposed through [hosted analytics](../post-analytics/README.md) and the social endpoints. See the [standalone Inbox](../standalone-inbox.md) for stateless calls. If GitHub cannot confirm a write, check the repository before retrying.
