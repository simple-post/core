# Instagram Story replies

Set a random INSTAGRAM_STORY_VERIFY_TOKEN on the scheduler to enable the rollout. Subscribe the Instagram messages webhook to /api/webhooks/instagram/stories with that verification token for both app configurations. Use a field-specific callback override where other fields use a different URL. Reconnect a Social Inbox tester with Instagram enabled. Publish a Story, send a private text reply from a different account and verify that the Story reply appears once. Reply privately and verify delivery in Instagram. Replay the webhook and confirm that no duplicate appears.

Only matching Story text replies for posts published through this connection are imported. Other DMs are discarded. The sender ID stays on the server. Replying closes after 24 hours. An expired media preview does not extend the window.
