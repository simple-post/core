# Hosted pricing rollout

This is an opt-in rollout. Deploy the Gallery migration, API and worker together before enabling the scheduler. Apply the scheduler migration before starting the new scheduler web or worker processes. Old clients and subscriptions continue to use their existing identifiers.

## Configuration

Use the environment's secret manager for Stripe credentials. Keep all existing legacy price identifiers. Configure the following recurring, fixed, licensed, quantity-one Stripe prices separately for test and live mode. Each ID must support both USD and EUR at the amounts below. Checkout and plan changes retrieve the selected price and reject mismatched amounts, currency options or intervals.

| Monthly variable | Yearly variable | Monthly USD / EUR | Yearly USD / EUR |
| --- | --- | ---: | ---: |
| STRIPE_STARTER_MONTHLY_PRICE_ID | STRIPE_STARTER_YEARLY_PRICE_ID | 9 | 90 |
| STRIPE_CREATOR_MONTHLY_PRICE_ID | STRIPE_CREATOR_YEARLY_PRICE_ID | 19 | 190 |
| STRIPE_STUDIO_MONTHLY_PRICE_ID | STRIPE_STUDIO_YEARLY_PRICE_ID | 39 | 390 |
| STRIPE_AGENCY_MONTHLY_PRICE_ID | STRIPE_AGENCY_YEARLY_PRICE_ID | 79 | 790 |

- Confirm existing tax settings, product tax codes, currency option tax behavior and receipts with the billing owner. This release leaves Stripe Tax configuration unchanged.
- Keep payment recovery, invoices and cancellation in the Stripe portal. Disable plan switching in the portal so changes go through the app's account, seat, team and storage checks. Keep subscription and invoice events subscribed, including payment failures, cancellations, charge.refunded and refund.updated. Include checkout.session.completed, checkout.session.expired, checkout.session.async_payment_succeeded and checkout.session.async_payment_failed.
- Both hosted profiles pin PRICING_V2_ENABLED to "false" in scheduler/lib/config/runtime.ts. Enable the DEV profile first in a reviewed commit, verify it, then promote the PROD profile in a separate release. A runtime variable alone cannot enable a hosted profile. Unprofiled tests and the local docs exporter can use PRICING_V2_ENABLED=true. Verify the signed Media peer connection, video configuration and worker health first. The same switch releases Media, team workflows, BIGBANG and video, plus the default Analytics and Inbox platforms. Explicit grants take precedence. Existing post permissions continue to govern video. Private library operations still require Media consent.
- Verify all eight prices in both currencies in test mode. Exercise a rejected payment, a retry, an upgrade, both frequency changes, legacy renewal, trial conversion, cancellation and a replayed signed event. Verify the subscription line, renewal date and quota reset separately. Check the proration invoice. Never use live credentials in CI.
- Publish the website and billing guide only after those checks pass on the target environment. Do not remove price IDs after sales begin. Disabling the switch restores the earlier purchase surface and pilot gates, so coordinate any rollback with support for affected subscribers. Preserve both database migrations.

## Measurement

Run [the read-only report](./subscription-pricing.sql) on the scheduler database. Views are distinct per account, plan, cadence and UTC day. Checkout events measure intent and completion. Only signed positive-value invoices count as cash. Inspect billing reason to separate subscription creation, renewal and changes. Keep currencies separate. Historical observations without an interval remain unknown. The X cost alert spreads yearly invoices over one year as an operational estimate. The cash report keeps actual payment dates.

Usage events count Media operations by result, team actions, depth attempts and generated voiceover seconds. Denial events carry the resource and count where available. Do not sum attempted uploads as stored bytes or requests as completed analyses. The authoritative storage and AI counters are the Gallery aggregates, including unexpired upload reservations, and the Billing usage view reads these directly. The trial gets 50 analyses total. Paid analysis and voiceover reset in UTC. Posts use the Stripe anniversary each month, including on yearly plans. First checkout and reactivation check connections, seats and workspaces. Existing files stay available and Gallery blocks further uploads above the storage allowance. Active plan changes also check storage and pending uploads. Existing scheduled deliveries are preserved. Editing a counted record adds no usage. Releasing a team draft creates the billable record.

Operational events are best effort. Internal accounts are excluded from the report. No filenames, personal identifiers, scripts or post text are included in event properties.
