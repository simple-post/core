# Google Business Profile

Use **Accounts → Google Business Profile** to publish an update on Google Search and Maps, check post status, see performance for a location, or reply to a customer review. The provider ID is `googlebusiness`. An operator deploying the feature must first [register the Google OAuth application](./GoogleBusinessAppSetup.md).

## Use the web app

1. Choose **Continue with Google**. Sign in as an owner or authorized manager of the business. Select an account, then check the location name, store code and numeric ID.
2. Choose the task. The workspace works directly with Google. No Google profile, token, review or metric is added to the shared Scheduler data store.
3. For a public change, review the exact location, text, media link, button and timing before confirming. To end access, use **Disconnect** or remove the app in [Google account connections](https://myaccount.google.com/connections).

| Task        | What Google provides                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Create post | One standard update of up to 1,500 characters, with an optional public HTTPS photo and action button. Use a permanent photo URL. A call button uses the business phone number. Other buttons require a destination URL.                                                                                                                                                                                                                                            |
| Schedule    | Select a future local time and check the timestamp in the preview. Google manages [native scheduling](https://developers.google.com/my-business/reference/rest/v4/accounts.locations.localPosts) after confirmation, even if you close the browser. Review or cancel it on Google.                                                                                                                                                                                 |
| Posts       | [Recent posts](https://developers.google.com/my-business/reference/rest/v4/accounts.locations.localPosts/list), publication state and a public link where available. Google can still moderate or reject an accepted submission. Check this list before retrying an uncertain write.                                                                                                                                                                               |
| Analytics   | [Daily location metrics](https://developers.google.com/my-business/reference/performance/rest/v1/locations/fetchMultiDailyMetricsTimeSeries) for up to 31 consecutive days, including desktop and mobile impressions for Search and Maps, directions, call clicks and website clicks. Missing days stay blank. Google [retired individual post insights](https://developers.google.com/my-business/content/sunset-dates) on February 20, 2023 with no replacement. |
| Reviews     | A location-level [review inbox](https://developers.google.com/my-business/reference/rest/v4/accounts.locations.reviews/list) for verified locations, including star ratings, review count, average rating, review text and the current owner reply. Read through pages and [publish or replace a public reply](https://developers.google.com/my-business/reference/rest/v4/accounts.locations.reviews/updateReply) of up to 4,096 UTF-8 bytes.                     |

The current integration covers standard updates only. It excludes event and offer creation, video uploads, comment likes and private messaging. A review belongs to a location. There is no post comment feed. Only respond with the business owner's authorization. The client checks review and reply timestamps immediately before an update. Google does not expose a conditional write on this endpoint, so avoid simultaneous edits.

## Hosted API, MCP and CLI

Under [Google’s project access and content policies](https://developers.google.com/my-business/content/policies), third parties cannot automate Google operations through a provider's project. The hosted interfaces prepare an encrypted, user-bound link valid for 15 minutes. A person must open the link, sign in, select the location and approve each change. The link can carry your own draft. It cannot grant Google access or return Google's content to an assistant.

Use MCP `prepare_google_business` with `posts:write` or authenticated `POST /api/v1/googlebusiness`. Supported actions are `publish`, `posts`, `performance` and `reviews`. The latter opens the review inbox for reading and replying. Only `publish` accepts an optional `update`.

```json
{
  "action": "publish",
  "update": {
    "summary": "Our kitchen now opens for breakfast at 8 am.",
    "languageCode": "en",
    "photoUrl": "https://example.org/breakfast.jpg",
    "callToAction": { "actionType": "BOOK", "url": "https://example.org/reservations" }
  }
}
```

Open the returned `url` unchanged, including its fragment. A response with `requiresUserAction: true` confirms only that the link is ready. To prefill native scheduling, add `update.scheduledTime` as a future timestamp with a timezone. The `CALL` button takes no URL. Other choices are `BOOK`, `ORDER`, `SHOP`, `LEARN_MORE` and `SIGN_UP`.

```sh
simplepost connect
simplepost googlebusiness publish --text "Open Saturday" --button CALL
simplepost googlebusiness posts
simplepost googlebusiness performance
simplepost googlebusiness reviews
```

## Direct use by the approved project operator

Only use direct operations for your own project and listings you are authorized to manage. For a customer's hosted integration, use the browser flow above. Share neither the project credentials nor programmatic API access with third parties. Keep Google data out of logs, databases, exports and downstream services.

The SDK and local CLI take a current OAuth access token with the `business.manage` scope. The CLI accepts `GOOGLE_BUSINESS_ACCESS_TOKEN` from the process environment or prompts privately. It does not save the token or request offline access. Renew it when it expires. Never pass OAuth tokens to assistants or on the command line.

```sh
simplepost googlebusiness accounts --local
simplepost googlebusiness locations --local --account-id 123
simplepost googlebusiness publish --local --account-id 123 --location-id 456 --text "Open Saturday" --confirm
simplepost googlebusiness posts --local --account-id 123 --location-id 456
simplepost googlebusiness performance --local --account-id 123 --location-id 456 --start 2026-03-01 --end 2026-03-07
simplepost googlebusiness reviews --local --account-id 123 --location-id 456
simplepost googlebusiness reply --local --account-id 123 --location-id 456 --review-id REVIEW_ID --review-time REVIEW_UPDATED_AT --text "Thank you for visiting!" --confirm
```

Use `--cursor` with a returned `nextCursor`. Use `--parent-account-id` for organization or group account discovery. To replace a reply, include `--reply-time` with that reply’s exact `updatedAt`. Refresh the reviews if an edit conflict is reported.

```ts
import { googleBusiness } from "@simple-post/sdk/googlebusiness";

const result = await googleBusiness(accessToken, {
  action: "reviews",
  accountId: "123",
  locationId: "456",
});
```

The SDK accepts the same actions plus `accounts`, `locations` and `reply`. Use string IDs throughout. `performance` takes `start` and `end` dates. `publish` and `reply` require `confirmed: true` after express approval. For `reply`, provide `reviewId`, `text`, `expectedReviewTime` and, when replacing an answer, `expectedReplyTime`. Catch `GoogleBusinessError` and inspect `uncertain` before retrying.

On a **private operator-only standalone HTTP server**, enable `GOOGLE_BUSINESS_OPERATOR_API=true` and configure `GOOGLE_BUSINESS_ACCOUNT_ID`, `GOOGLE_BUSINESS_LOCATION_ID` and `GOOGLE_BUSINESS_ACCESS_TOKEN` through secure environment injection. Keep it disabled on shared servers. Use the existing `x-api-key` header for `POST /api/v1/googlebusiness`. The request is the SDK action object, with IDs matching that one configured location. No credentials in the body. Discovery remains local. This endpoint directly performs approved operations and returns live results with `Cache-Control: private, no-store`. Rotate the operator token when needed.
