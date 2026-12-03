# Browser video in SimplePost

Attach two to twelve photos to an editable post, choose **Create video**, export an MP4 and select **Use video in draft**. The browser renders and encodes the file. The draft's attachment changes only after the user selects that action and the existing media upload succeeds.

The optional depth service uses the private worker in `workers/video-depth`. Configure `VIDEO_DEPTH_URL` and `VIDEO_DEPTH_TOKEN` in the scheduler. Keep the token server-side. The editor starts with pan and zoom. Changing the parallax direction requests depth for that photo. The editor can read photo URLs from the app or CORS-enabled media storage.
