# Instagram Story replies

All Instagram webhook fields use one callback, `/api/webhooks/instagram`. Meta keeps one Instagram callback URL per app, so do not register a separate URL for Stories.

Story replies are available only to users with the `ENGAGEMENT_ADVANCED` grant, on top of Social Inbox access. In a team workspace the connection owner needs it for replies to arrive, and each member needs it to see them. Everyone else sees no trace of the feature and is not asked for a new permission.

To enable the rollout on the scheduler:

1. Set `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` to a random value.
2. Set `INSTAGRAM_STORY_REPLIES=true`. Without it the webhook stays available to other features and no messaging permission is requested.
3. In Meta, point the Instagram webhook of both app configurations at `/api/webhooks/instagram` with that token and subscribe to `messages`.

For users with the grant, existing Instagram connections in Social Inbox then show a reconnect prompt, because replies need a private messaging permission. Comments keep syncing in the meantime.

To test, reconnect a Social Inbox tester with Instagram enabled. Publish a Story, send a private text reply from a different account and verify that the Story reply appears once. Reply privately and verify delivery in Instagram. Replay the webhook and confirm that no duplicate appears.

Only matching Story text replies for posts published through this connection are imported. Other DMs are discarded. The sender ID stays on the server. Replying closes after 24 hours. An expired media preview does not extend the window.
