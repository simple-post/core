# Instagram

The maintained [Instagram guide](https://docs.simplepost.social/instagram) covers credentials, examples, and platform limits. For hosted users, start with [account connection requirements](https://docs.simplepost.social/accounts#instagram).

Platform tables distinguish published SDK behavior from current hosted/core behavior. See [release scope](https://docs.simplepost.social/release-policy#published-packages-and-hosted-features) before using main-branch capabilities with an npm release.

## Test Page-linked publishing in the scheduler

1. Set `NEXT_PUBLIC_INSTAGRAM_FACEBOOK_LOGIN=true` for the local scheduler and configure its existing `FACEBOOK_CLIENT_ID` and `FACEBOOK_CLIENT_SECRET` with a Meta app that has the Instagram publishing permissions. Use a development database.
2. Register `<NEXT_PUBLIC_APP_URL>/api/connect/callback/facebook` on that Meta app. Use a registered HTTPS development URL if Meta rejects the local callback.
3. Restart the scheduler. From **Accounts → Connect account → Instagram**, choose **Connect through a Facebook Page** and select the Instagram professional account linked to a Page you have permission to publish to.
4. Compose a photo, carousel or single video for that Instagram account and enable **Paid Partnership**. A video can use **Reel only** or **Reel and Story**; with **Reel and Story**, only the Reel carries the label because Stories cannot. Publish immediately or schedule it. For the API, use `accountOptions[accountId].paidPartnership: true`. Inspect the published post on Instagram to confirm its native label.

Use an eligible test Instagram account. Meta may require extra permissions for Page access granted through Business Manager. The pilot requests publishing permissions. Any existing direct Instagram connection uses the original login until you authorize the same Instagram ID through the Page picker. A reconnect through a Facebook Page requires the same Instagram ID.
