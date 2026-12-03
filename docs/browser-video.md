# Browser video in SimplePost

Attach two to twelve photos to an editable post, choose **Create video**, export an MP4 and select **Use video in draft**. The browser renders and encodes the file. The draft's attachment changes only after the user selects that action and the existing media upload succeeds.

The optional depth service uses the private worker in `workers/video-depth`. Configure `VIDEO_DEPTH_URL` and `VIDEO_DEPTH_TOKEN` in the scheduler. Keep the token server-side. The editor starts with pan and zoom. Changing the parallax direction requests depth for that photo. The editor can read photo URLs from the app or CORS-enabled media storage.

## Enable the personal-account pilot

Apply the Prisma migration before granting `VIDEO_EDITOR`. The migration creates the feature enum and leaves all accounts unassigned. The feature ignores `GLOBAL_FEATURES` during the pilot.

Run [the pilot grant script](../scheduler/scripts/grant-video-editor-pilot.sql) with `psql -v pilot_email=… -f scheduler/scripts/grant-video-editor-pilot.sql` against the intended database. It requires one verified match and stops if a different account already holds the grant. For the MCP editor, the same account also needs the existing `PLUGIN_EXTENSIONS` grant and a connection with draft write access. Remove the pilot account's `VIDEO_EDITOR` grant to disable access on its next request.
