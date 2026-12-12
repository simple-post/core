# Discourse

Publish a regular topic in a specific forum category. One connection represents a user and category on one HTTPS forum. Requests go straight to the [Discourse API](https://docs.discourse.org/).

## Connect

1. Ask the forum administrator for a [single-user API key](https://meta.discourse.org/t/create-and-configure-an-api-key/230124) with the least privileges required. Use a dedicated posting user with access to the intended category. Avoid an all-users admin key. The key must permit the current session, category lookup, topic and post reads, topic creation, replies, post actions, user summary and uploads where applicable.
2. Select Discourse in Accounts and enter the public forum origin, API username, numeric category ID and key. For a category URL ending in `/c/announcements/7`, enter `7`. Check the forum and category before posting. Replies are visible to people with access to that topic.
3. In a self-hosted build add `discourse` to `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS`. Only HTTPS origins on the default port are accepted. Redirects, private addresses and subpath installs are unsupported.

## Publish and follow up

- Supply Markdown in the message. An optional account-level `title` overrides the first nonblank line. The body stays intact. The editor supports up to 32,000 characters, a single-line title up to 255 characters and ten direct composer uploads. Forum-specific category, length, attachment and moderation rules still apply. If the topic enters moderation, verify the queue before resubmitting.
- The returned ID is the topic ID. Analytics report views, topic likes and the number of posts after the opening post. The account summary reflects the forum user across categories. Hidden statistics are omitted.
- Inbox [pages the topic stream](https://meta.discourse.org/t/260886) and excludes private messages, hidden posts and system entries. Replies reference the selected post number in the topic. Likes use the underlying post ID. Closed and archived topics do not offer replies.

Use the same connected account ID for web, hosted REST, MCP and hosted CLI publishing, analytics and Inbox. In MCP use `list_accounts` and `create_post`, with `accountOptions[accountId].title` as needed.

For the local CLI run `simplepost account add discourse` and enter the key at the secret prompt. With an alias of `news` use `simplepost post --account discourse:news --discourse-title "Community release notes" --text "This release includes the following changes."`

For the SDK set `discourse.credentials` with `instanceUrl`, `username`, `apiKey` and a numeric `categoryId`. Environment equivalents are `DISCOURSE_INSTANCE_URL`, `DISCOURSE_USERNAME`, `DISCOURSE_API_KEY` and `DISCOURSE_CATEGORY_ID`. The standalone server uses these same fields inside the configured account's credentials. See [stateless Inbox](../standalone-inbox.md).
