# Hosted Media access

The hosted release enables Media for verified users without an individual grant. Service credentials, consent and plan allowances still apply. The separate Simple Photo connection retains its own access checks.

## Activation

1. Deploy the Simple Photo migration and app first. Set `NEXT_PUBLIC_PRIVATE_GALLERIES=true` on Photo. Stage and production also require `NEXT_PUBLIC_PRIVATE_GALLERIES_PRODUCTION_ENABLED=true`. Verify its private asset processing, mobile import, account deletion and AI workers are running.
2. Follow [the partner configuration](simple-photo-connection.md). Set the same fresh, separate `POST_MEDIA_SECRET` of at least 32 random characters on both backends and workers. Configure `PARTNER_APP_ORIGIN` on each side to point at the other deployment, including workers. Set explicit test origins outside production.
3. Apply the SimplePost migration and deploy SimplePost. Check that a verified account with no pilot grants can open Media and give consent. Confirm an unverified account cannot access a private library.
4. MCP clients must request `media:read` for inspection. Add `posts:write` to attach files via `attach_library_media` or `create_post`. Add `media:write` to upload, organize or request AI sorting. Attaching requires no library write access. Register a new client if the original scope set is narrower.
5. Upload an image and a short video, verify Unsorted and a named album, enable analysis and try preview, apply and undo. Use both composer inputs. Verify deleting a library original leaves an already scheduled copy intact. With a partner pilot account, link Photo and allow browsing from the connection in Media. Verify disconnect blocks new reads on both sides.

Removing an individual grant does not disable globally released Media. Keep service credentials for account deletion retries. In-flight work may finish and previously issued signed links remain usable until expiry.

## Ownership and usage

Simple Photo stores drafts, originals, AI metadata and analysis jobs for a dedicated non-login owner derived from the SimplePost user ID. No email match grants access. Sharing is optional, uses the existing connection and requires a separate opt-in to show SimplePost files in Photo. Copies survive disconnect. SimplePost imports each attachment into post storage, recording a source ID by URL hash. Device uploads stay post-only unless explicitly saved.

| SimplePost tier | Storage | Monthly analyzed files |
| --------------- | ------: | ---------------------: |
| Trial           |   1 GiB |                     50 |
| Basic           |   5 GiB |                    250 |
| Advanced        |  25 GiB |                  1,000 |
| Pro             | 100 GiB |                  5,000 |

Media accepts up to 100 MiB per file. Platform limits still apply. The Photo backend enforces these provisional limits independently of any consumer Photo plan. AI consent is specific to the library.
