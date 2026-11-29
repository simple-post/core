# Set up Instagram Unified Login

1. In the [Meta App Dashboard](https://developers.facebook.com/apps/), open the Meta app for SimplePost. The app must belong to a business portfolio and use Facebook Login for Business. Go to **Use cases → Manage messaging & content on Instagram → Customize → API setup with Unified login**.
2. Create or select an **Instagram Login Compatible** configuration. Request the Instagram account asset and these permissions: `instagram_basic`, `instagram_content_publish`, `instagram_manage_comments`, `instagram_manage_insights`, and Meta’s required `instagram_manage_messages`. Remove the ad account asset and ads permissions if they appear. Use a **System-user access token** with **Never** expiry for background publishing. A grant with a finite expiry requires a reconnect when it expires.
3. Save the exact HTTPS redirect URI `https://app.simplepost.social/api/connect/callback/instagram` (use the matching origin for staging). Copy the configuration ID. On the scheduler, add these server-side environment variables and redeploy:

   | Variable | Value |
   | --- | --- |
   | `INSTAGRAM_UNIFIED_CONFIG_ID` | The Unified Login configuration ID |
   | `INSTAGRAM_UNIFIED_CLIENT_ID` | The Meta app ID |
   | `INSTAGRAM_UNIFIED_CLIENT_SECRET` | The Meta app secret |

   Keep the existing `INSTAGRAM_CLIENT_ID` and `INSTAGRAM_CLIENT_SECRET` so old Instagram connections can keep refreshing.

4. Test in staging with a real professional Instagram account added as an **Instagram Tester**. In **Accounts**, try a fresh connection, then reconnect an existing Instagram account to the same profile. Check that it stays listed once and that a scheduled post publishes. Also check comments and insights if those features are enabled for the test user.
5. Before activating the new variables in production, put the Meta app in **Live** mode and obtain **Advanced Access** for any configured permissions that the app lacks. See [Meta’s setup and App Review guide](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started).

Once all three variables are set, new connections and reconnects use Unified Login. Existing connections keep using their original credentials until the user reconnects. No database migration is required. Users can sign in with Instagram or Facebook and will select a professional account from a business portfolio. A Facebook Page is optional. See [Meta’s migration guide](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/migration-guide).

If Meta grants access to several profiles, SimplePost asks which account to connect. If a reconnect cannot map a legacy account to a Unified Login ID because the old token is unavailable, SimplePost retries with legacy Instagram Login and verifies the existing account before replacing the token.

To pause new Unified Login attempts, remove the three `INSTAGRAM_UNIFIED_*` variables and redeploy a build that supports both login types. Already-connected Unified Login accounts continue using their current tokens.
