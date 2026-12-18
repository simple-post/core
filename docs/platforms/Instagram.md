# Instagram

The maintained [Instagram guide](https://docs.simplepost.social/instagram) covers credentials, examples, and platform limits. For hosted users, start with [account connection requirements](https://docs.simplepost.social/accounts#instagram).

Platform tables distinguish published SDK behavior from current hosted/core behavior. See [release scope](https://docs.simplepost.social/release-policy#published-packages-and-hosted-features) before using main-branch capabilities with an npm release.

## Test Page-linked publishing in the scheduler

1. Set `NEXT_PUBLIC_INSTAGRAM_FACEBOOK_LOGIN=true` for the local scheduler and configure its existing `FACEBOOK_CLIENT_ID` and `FACEBOOK_CLIENT_SECRET` with a Meta app that has the Instagram publishing permissions. Use a development database.
2. Register `<NEXT_PUBLIC_APP_URL>/api/connect/callback/facebook` on that Meta app. Use a registered HTTPS development URL if Meta rejects the local callback.
3. Restart the scheduler. From **Accounts → Connect account → Instagram**, choose **Connect through a Facebook Page** and select the Instagram professional account linked to a Page you have permission to publish to.
4. Compose a photo, carousel or single video for that Instagram account and enable **Paid Partnership**. A single photo can use **Feed only**, **Story only**, or **Feed and Story**. A video can use **Reel only**, **Story only**, or **Reel and Story**. With **both**, only the feed post or Reel carries the label because Stories cannot. Publish immediately or schedule it. For the API, use `accountOptions[accountId].paidPartnership: true`. Inspect the published post on Instagram to confirm its native label.
5. Photo Stories, collaborators, photo tags, locations, and the other Instagram container options are available when the account has the BIGBANG feature. A single photo can then use Story only or Feed and Story. Set collaborators (up to 3 usernames), a place by Facebook Page ID, and photo tags (`username` plus `x` and `y` from 0 to 1). A Reel can also set a cover URL, cover frame, audio name, feed sharing, and a trial. Product tags, caption polls, comment prompts, and brand partner IDs require the Facebook Page connection. Stories accept optional account tags; they do not accept collaborators, locations, or those Page-connection fields. For the API, set the same names on `accountOptions[accountId]`. Without BIGBANG, Instagram Stories stay limited to one video.

Use an eligible test Instagram account. Meta may require extra permissions for Page access granted through Business Manager. The pilot requests publishing permissions. Any existing direct Instagram connection uses the original login until you authorize the same Instagram ID through the Page picker. A reconnect through a Facebook Page requires the same Instagram ID.
