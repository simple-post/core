# WordPress.com

Connect one WordPress.com site per SimplePost account. The connection uses the [WordPress.com REST API](https://developer.wordpress.com/docs/api/rest-api-reference/) directly. A custom domain works when WordPress.com recognizes the site. Standalone WordPress installations without a WordPress.com connection are outside this integration.

## Connect a site

1. [Register a WordPress.com application](https://developer.wordpress.com/apps/) with the callback `https://<scheduler-host>/api/connect/callback/wordpress`.
2. Configure `WORDPRESS_CLIENT_ID` and `WORDPRESS_CLIENT_SECRET` on the scheduler. Include `wordpress` in `NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS` before building.
3. In **Accounts**, choose **WordPress.com**, approve access and select a site where you can publish posts. SimplePost verifies the numeric site ID from the authorization code exchange. Repeat for each site.

The scheduler requests `sites posts taxonomy media` for publishing. It adds `stats` for Analytics and `comments users` for Inbox when the corresponding SimplePost features are enabled for the account owner. If you override `OAUTH_ANALYTICS_SCOPES` or `SOCIAL_INBOX_OAUTH_PLATFORMS`, include `wordpress` in the relevant list. Reconnect after adding permissions or revoking a token. The app uses [single-site OAuth](https://developer.wordpress.com/docs/api/oauth2/) and does not request global access.

## Publish and schedule

Compose a message, select the site and optionally set the article title and comma-separated tags. SimplePost supports up to 100,000 body characters, 200 title characters, 15 tags and ten attachments. The default is plain text with line breaks preserved. Titles always use plain text. A missing title stays blank.

Select **Format as Markdown** for a specific site to format headings, lists, emphasis, block quotes, code, horizontal rules and links. Separate paragraphs with a blank line. End a line with two spaces to force a line break. The preview uses the same formatting rules as publishing. Your site's theme controls the final appearance.

Only absolute HTTP and HTTPS links without embedded credentials are clickable. Raw HTML and [WordPress shortcodes](https://developer.wordpress.org/apis/shortcode/) remain text. Markdown image syntax produces a link to the image. Attach images and videos separately to embed them. SimplePost parses Markdown locally and sends only supported elements to WordPress.com. Formatting applies only to the selected site's post body. Inbox replies stay plain text.

SimplePost imports each attachment into the [WordPress.com media library](https://developer.wordpress.com/docs/api/1.1/post/sites/%24site/media/new/) before [creating the post](https://developer.wordpress.com/docs/api/1.1/post/sites/%24site/posts/new/). The site's plan, permissions, storage quota and file types determine which uploads work, especially for video. On a partial import failure no post is submitted. Files already imported may remain in the site's library.

Publishing uses the site's visibility and subscriber notification settings. The request disables Jetpack Social forwarding. **Draft** and **Schedule** stay in SimplePost until publication. If WordPress.com leaves the publication outcome uncertain, check the site before retrying.

Use the same account options with MCP `validate_post`, `preview_post`, `create_post` and the scheduler's `POST /api/v1/posts`. The ID comes from `list_accounts` or `GET /api/v1/accounts`.

```json
{
  "message": "We added **three station stops** this month.",
  "postingMode": "draft",
  "accountIds": ["ACCOUNT_ID"],
  "accountOptions": {
    "ACCOUNT_ID": { "bodyFormat": "markdown", "title": "Travel notes", "tags": ["rail", "travel"] }
  }
}
```

## Analytics and Inbox

- **Post analytics** report lifetime [views, likes and comment counts](https://developer.wordpress.com/docs/api/1.1/get/sites/%24site/stats/post/%24post_id/). Without Stats access SimplePost tries the [post's own counters](https://developer.wordpress.com/docs/api/1.1/get/sites/%24site/posts/%24post_ID/). Missing metrics stay unreported.
- **Account analytics** report [subscribers and published post count](https://developer.wordpress.com/docs/api/1.1/get/sites/%24site/) when available. Subscribers map to followers. Use `get_post_analytics`, `get_account_analytics` or the [analytics endpoints](../post-analytics/README.md).
- **Inbox** lists [approved comments and nested replies](https://developer.wordpress.com/docs/api/1.1/get/sites/%24site/posts/%24post_ID/replies/) on tracked posts. The authorized user can [reply](https://developer.wordpress.com/docs/api/1.1/post/sites/%24site/comments/%24comment_ID/replies/new/) or [like a comment](https://developer.wordpress.com/docs/api/1.1/post/sites/%24site/comments/%24comment_ID/likes/new/) when the site permits it. Moderation can delay publication of a reply. Refresh using `refresh_inbox`, then use `list_inbox_items`, `reply_to_inbox_item` and `like_inbox_item`. See the [Inbox API](../scheduler-app/social-inbox.md#sdk-and-clients).

## CLI and SDK

With a scheduler connection, run `simplepost connect`, then select the site's SimplePost account. The following example publishes immediately.

```sh
simplepost post --app-account-id ACCOUNT_ID --text "**Opening day**" --wordpress-format markdown --wordpress-title "Spring" --wordpress-tags "parks,travel"
simplepost analytics --platform wordpress
simplepost inbox refresh --platform wordpress
simplepost inbox list --platform wordpress
```

For direct CLI publishing, register the CLI callback `http://127.0.0.1:5000/oauth/callback` or configure a registered loopback URI with `SIMPLE_POST_WORDPRESS_REDIRECT_URI`. Set `SIMPLE_POST_WORDPRESS_CLIENT_ID` and `SIMPLE_POST_WORDPRESS_CLIENT_SECRET`. To request access to post views, set `SIMPLEPOST_ANALYTICS_SCOPES=wordpress` before connecting. Then run `simplepost account add wordpress --alias blog`. Use `--account wordpress:blog` for publishing and `simplepost analytics post --account wordpress:blog --post-id POST_ID` for a native post. The CLI Inbox uses the scheduler connection and its tracked history.

The CLI accepts `--wordpress-format plain` or `--wordpress-format markdown` in both modes. In the SDK use `options.wordpress.bodyFormat`. With REST or MCP, set `accountOptions[ACCOUNT_ID].bodyFormat` to `"markdown"` or `"plain"`. Omitting the option preserves plain text. The standalone server uses the same account options with `postingMode` set to `"now"`.

Direct SDK usage accepts `options.wordpress.credentials` with `siteId` and `accessToken` strings, or `WORDPRESS_SITE_ID` and `WORDPRESS_ACCESS_TOKEN` in the calling environment. The standalone HTTP server takes the same credentials under the configured WordPress account. Keep tokens out of post requests and version control.
