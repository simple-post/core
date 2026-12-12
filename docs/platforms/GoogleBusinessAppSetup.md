# Register Google Business Profile for SimplePost

These steps are for the deployment operator. People using the [hosted browser workspace](./GoogleBusiness.md) authorize their location with Google. They do not need a developer project.

## Google approval

1. Check Google’s [Business Profile prerequisites](https://developers.google.com/my-business/content/prereqs). The applicant needs to manage a verified, active profile for at least 60 days and have a business website. Use an email listed as an owner or manager.
2. In [Google Cloud](https://console.cloud.google.com/), create a dedicated project and copy its **project number**. Using a dedicated project keeps Business Profile consent and revocation separate from other Google services.
3. Sign in to the [Business Profile API application form](https://support.google.com/business/contact/api_default), choose **Application for Basic API Access**, and describe the actual signed-in management workflow. Wait for project approval. Zero quota indicates access is pending or unavailable.
4. Follow [Basic setup](https://developers.google.com/my-business/content/basic-setup) and enable the APIs. This integration calls the following services.

| Service                              | Operations                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| My Business Account Management API   | [List authorized accounts and groups](https://developers.google.com/my-business/reference/accountmanagement/rest/v1/accounts/list)                                                         |
| My Business Business Information API | [List a selected account’s locations](https://developers.google.com/my-business/reference/businessinformation/rest/v1/accounts.locations/list)                                             |
| Google My Business API               | [Local posts](https://developers.google.com/my-business/content/posts-data) and [reviews](https://developers.google.com/my-business/reference/rest/v4/accounts.locations.reviews) using v4 |
| Business Profile Performance API     | [Daily metrics](https://developers.google.com/my-business/reference/performance/rest/v1/DailyMetric) using v1                                                                              |

## Browser authorization

Configure [OAuth for Business Profile](https://developers.google.com/my-business/content/implement-oauth), including the app name, verified domain, support contact, privacy policy and audience. Request only `https://www.googleapis.com/auth/business.manage`. Add test users during development and complete any Google OAuth verification required before public launch.

Create a **Web application** OAuth client. Under **Authorized JavaScript origins**, register the exact scheduler origin, for example `https://app.example.org`. Use a separate development origin such as `http://localhost:3000` for local tests. The [Google Identity Services token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model) uses a popup, so this integration has no redirect URI, web client secret, refresh token or service account.

Set the following before building and running Scheduler. Leave the client ID blank to disable the Google workspace and MCP tool.

```dotenv
NEXT_PUBLIC_APP_URL=https://app.example.org
NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID=YOUR_WEB_CLIENT_ID.apps.googleusercontent.com
```

Keep the server's existing `SCHEDULER_ENCRYPTION_KEY` private and consistent across replicas. It protects draft handoffs. The browser holds the Google token in memory and contacts Google directly over HTTPS. If a custom security policy blocks sign-in, allow the Google Identity Services script, popup and frame from `accounts.google.com` and HTTPS connections to the four services above. Follow [Google’s browser setup guide](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid).

## Check before rollout

- Sign in to SimplePost and open **Accounts → Google Business Profile**. Authorize a test manager and verify the account list and exact location. Open **Posts**, **Analytics** and **Reviews**. These reads should not publish anything.
- Test an authenticated `prepare_google_business` or REST handoff. Confirm the selected task appears in the same user’s browser. Verify that an unrelated user cannot redeem the draft.
- Test only explicitly authorized public changes on a real managed listing. Check the listing after a timeout. Google may moderate content after accepting it. Verify revocation through **Disconnect** and [Google account connections](https://myaccount.google.com/connections).
- Review the [Business Profile API policies](https://developers.google.com/my-business/content/policies) and [usage limits](https://developers.google.com/my-business/content/limits) before launch. The operator is responsible for owner consent, notifications, access removal and data handling. Do not feed Google content into analytics archives, response logging, session replay, automatic replies or third-party API bridges. Keep the optional direct standalone operation disabled on hosted deployments.
