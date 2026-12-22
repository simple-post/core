# Browser video in SimplePost

Attach two to twelve photos to an editable post, choose **Create video**, export an MP4 and select **Use video in draft**. The browser renders and encodes the file. The draft's attachment changes only after the user selects that action and the existing media upload succeeds.

The optional depth service uses the private worker in `workers/video-depth`. Configure `VIDEO_DEPTH_URL` and `VIDEO_DEPTH_TOKEN` in the scheduler. Keep the token server-side. The default parallax effect requests depth for each photo as needed. Browser previews and MP4 exports use orthographic projection to reduce stretching along foreground edges. The editor can read photo URLs from the app or CORS-enabled media storage.

The ChatGPT post editor uses the existing post permissions for video. With `posts:read`, the editor receives five-minute photo and depth links in the working copy's widget metadata. Links are limited to owned attachments in the current revision of an active session. They expire when the working copy changes. The editor can also use direct image reads and the app-only photo tool where supported.

The browser encodes the MP4 locally. ChatGPT can block local video playback, so full-cut previews and exports use temporary SimplePost storage. Each render refreshes the working copy with `posts:write` and receives a single-use SimplePost upload URL for that revision in widget metadata. **Use video in draft** attaches the existing export without uploading twice. Unused renders enter the cleanup queue. The endpoint accepts MP4s up to the web upload limit, queues unused uploads for cleanup and expires after five minutes. Hosts without this metadata can still use the app-only upload tool. Neither path requires private Media library access.

For the app-only tool's direct uploads, the production bucket policy is in `scheduler/config/r2-cors.json`, and the development bucket policy is in `scheduler/config/r2-cors-dev.json`. Each widget origin has its own PUT rule for the Content-Type header. Preserve any additional live rules when updating either bucket.

## Enable the personal-account pilot

Apply the Prisma migration before granting `VIDEO_EDITOR`. The migration creates the feature enum and leaves all accounts unassigned. The feature ignores `GLOBAL_FEATURES` during the pilot.

Run [the pilot grant script](../scheduler/scripts/grant-video-editor-pilot.sql) with `psql -v pilot_email=… -f scheduler/scripts/grant-video-editor-pilot.sql` against the intended database. It requires one verified match and stops if a different account already holds the grant. For the MCP editor, the same account also needs the existing `PLUGIN_EXTENSIONS` grant and a connection with draft write access. Remove the pilot account's `VIDEO_EDITOR` grant to disable access on its next request.

## Test the photo video pilot

Apply the checked-in project migration to a review database and deploy the updated private video worker. Set `VIDEO_DEPTH_URL`, `VIDEO_DEPTH_TOKEN` and `PHOTO_VIDEO_ENABLED=true` on the scheduler. Configure managed media storage with browser CORS, and keep the existing scheduled dispatch running for render recovery and expiry cleanup. The hosted tools and media handoff also require the existing `VIDEO_EDITOR` grant. Set the environment flag only after the worker is ready. Remove the grant to revoke access or turn off `PHOTO_VIDEO_ENABLED` to pause hosted renders.

Use dedicated accounts for the two review paths.

1. In the web composer, attach six photos and choose **Create video**. Change one shot, then choose **Schedule** in the editor. Verify that SimplePost renders and attaches the MP4, opens the schedule controls, and waits for you to submit the post. Repeat after manually exporting and verify the MP4 is reused. Cancel an in-progress render and confirm your photo attachment set is still in the composer.
2. Connect a pilot account whose publishing trial has expired to the existing SimplePost MCP endpoint. Attach six numbered JPEGs or PNGs and ask for a 12-second vertical video. Wait for the render, open the editor, and play and download the MP4. Ask to shorten the last shot, then change a caption by hand and export. Verify both edits from the downloaded video. The posting CTA goes to the composer handoff with the exact finished revision. An account with publishing access can open the composer with the MP4 attached. An expired account can still download it and can choose a plan to publish.
3. In a text-only MCP client, use `create_photo_video` with direct photo links you have permission to share. Call `render_photo_video` with the returned ID and revision. Check `get_photo_video` until ready. The download works independently of the posting link.
4. Sign in as a different user and try to open the result through the composer handoff. Confirm that the project lookup fails and that an account without the grant sees neither the web editor nor the photo video tools. Photo and MP4 media links currently use the managed media CDN and are accessible to anyone with the URL. Scratch projects expire after 24 hours. Media attached to an existing post follows that post's retention.

Hosted renders support 2–12 source photos, up to 30 seconds, and still, zoom or pan motion. The initial limits are five projects and twenty render requests per account in 24 hours. The browser editor retains its existing audio and parallax controls.

## Refined parallax

Choose **Camera motion → Parallax rendering → LaMa · Refined edges** on a moving shot. Standard remains selected for existing projects. LaMa reconstructs hidden background details on the private depth worker. Initial preparation can take several seconds per tile. Check thin edges before exporting. Use `lama: true` in photo-video settings for the whole project or in a shot edit for one photo. Still frames skip reconstruction.
