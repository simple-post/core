# OpenTelemetry and SigNoz

The Scheduler app is instrumented with vendor-neutral OpenTelemetry. It exports server traces, application metrics, and correlated Pino logs over OTLP/HTTP. Telemetry is disabled by default and has no network activity until an OTLP endpoint is configured.

## SigNoz Cloud

Add these runtime variables to the Scheduler service in Coolify, replacing the region and key with the values from SigNoz:

```dotenv
OTEL_EXPORTER_OTLP_ENDPOINT=https://ingest.eu.signoz.cloud:443
OTEL_EXPORTER_OTLP_HEADERS=signoz-ingestion-key=YOUR_INGESTION_KEY
OTEL_SERVICE_NAME=simplepost-scheduler
OTEL_SERVICE_VERSION=YOUR_IMAGE_TAG_OR_GIT_SHA
OTEL_DEPLOYMENT_ENVIRONMENT=production
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=0.1
```

Use the base endpoint without `/v1/traces`; the OTLP exporters append the path for each signal. Set `OTEL_SERVICE_VERSION` to a new value for every deployment so SigNoz can identify releases.

For self-hosted SigNoz, point `OTEL_EXPORTER_OTLP_ENDPOINT` at its OpenTelemetry Collector, commonly `http://otel-collector:4318`, and omit the ingestion-key header unless your Collector requires authentication.

## Exported signals

Automatic server instrumentation provides Next.js request spans, outgoing HTTP/`fetch` spans, W3C trace-context propagation, exception status, and framework attributes. Custom spans cover:

- `simplepost.publish`: an immediate or scheduled multi-account publish
- `simplepost.publish.account`: one target platform within a publish
- `simplepost.repost`: a multi-account repost
- `simplepost.scheduler.dispatch`: one scheduled-dispatch run

Metrics intentionally contain only bounded operational dimensions such as platform, operation, outcome, counts, and media presence. Publish spans also carry the opaque SimplePost user, post, and connected-account IDs needed to correlate a failure with application records. Post text, credentials, provider payloads, usernames, and post URLs are not attached to spans or metrics.

The following custom metrics are exported:

| Metric                                   | Type      | Purpose                                                               |
| ---------------------------------------- | --------- | --------------------------------------------------------------------- |
| `simplepost.posting.targets`             | Counter   | Publishing results by operation, platform, and outcome                |
| `simplepost.posting.batches`             | Counter   | Publishing batches by operation and outcome, including fatal failures |
| `simplepost.posting.batch.duration`      | Histogram | End-to-end post/repost duration                                       |
| `simplepost.scheduler.dispatch.runs`     | Counter   | Dispatch runs by outcome                                              |
| `simplepost.scheduler.dispatch.duration` | Histogram | Dispatch-run duration                                                 |
| `simplepost.scheduler.posts`             | Counter   | Scheduled posts/reposts by outcome                                    |
| `simplepost.scheduler.stale_recovered`   | Counter   | Interrupted publishes recovered by the scheduler                      |
| `simplepost.scheduler.queue.lag`         | Histogram | Age of the oldest due post/repost at dispatch time                    |
| `simplepost.credentials.refresh`         | Counter   | Background credential-refresh results                                 |

Pino logs continue to be written as JSON to stdout and are also sent through the OpenTelemetry Logs SDK. Logs emitted inside a span include `trace_id`, `span_id`, and `trace_flags`, enabling direct trace/log correlation in SigNoz. Existing application redaction remains active before log export.

Publishing logs include the opaque user/post/account IDs, the user's name and email for scheduled work, the normalized `@handle` for every platform that supplied a username, source (`api`, `mcp`, or `scheduler`), content length, and a whitespace-normalized content preview capped at 280 characters. Providers without a real handle retain a readable account-name and ID fallback. Error/fatal reports use the [shared error-reporting contract](../docs/error-reporting.md): readable Telegram/SigNoz summaries include destination identifiers and trace ID, with sanitized complete stacks in SigNoz attributes and no content previews in the alert. Credentials and provider options remain redacted. A handled per-segment failure is logged at `warn`; the final per-platform outcome is the single `error` event, avoiding duplicate alerts for one failure.

If your Collector already tails Docker stdout, set `OTEL_LOGS_EXPORTER=none` to prevent duplicate ingestion. Trace IDs remain in stdout logs while tracing is active.

## Optional controls

```dotenv
# Export all traces during initial verification
OTEL_TRACES_SAMPLER=always_on

# Faster metrics during initial verification (milliseconds)
OTEL_METRIC_EXPORT_INTERVAL=15000

# OpenTelemetry SDK diagnostics on the console. Defaults to error so failed
# exports are visible; raise to debug for troubleshooting or set none to mute.
OTEL_LOG_LEVEL=debug

# Disable one or all signals
OTEL_LOGS_EXPORTER=none
OTEL_METRICS_EXPORTER=none
OTEL_TRACES_EXPORTER=none
OTEL_SDK_DISABLED=true
```

Per-signal endpoint variables are supported when the signals go to different Collectors. Unlike the base endpoint, each one must include its full signal path:

```dotenv
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=https://collector.example/v1/traces
OTEL_EXPORTER_OTLP_METRICS_ENDPOINT=https://collector.example/v1/metrics
OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=https://collector.example/v1/logs
```

## Initial SigNoz setup

After deployment, generate a test API request and one test publish. Confirm that:

1. `simplepost-scheduler` appears under Services.
2. A request trace contains a `simplepost.publish` span and a child `simplepost.publish.account` span.
3. Logs filtered by `service.name = simplepost-scheduler` contain trace IDs.
4. The custom metrics above appear after the export interval.

Recommended first alerts:

- HTTP 5xx rate above 2% for five minutes
- p95 `simplepost.posting.batch.duration` above the expected publishing window
- `simplepost.posting.targets` failure ratio above 5%
- Any increase in `simplepost.scheduler.stale_recovered`
- Any increase in failed `simplepost.credentials.refresh`
- No `simplepost.scheduler.dispatch.runs` datapoints for longer than twice the cron interval

## Error classification

TikTok's terminal `FAILED` status is recorded as `PUBLISH_REJECTED`, with its
failure code and publish ID retained for diagnosis. Confirmed `photo_pull_failed`,
`video_pull_failed`, and `internal` processing failures use the existing scheduled
retry flow at one-minute intervals, with up to three automatic retries on the
original post. API, MCP, and scheduled publishing share this policy and preserve
successful destinations. Uncertain transport outcomes still require reconciliation.

Instagram `PREPARATION_ERROR` results with a terminal media-container processing
status (`ERROR` or `EXPIRED`) also retry on the original post at one-minute intervals,
up to three times. The Instagram retry count persists independently of TikTok's
budget. These failures occur before publication; generic preparation errors,
credential failures and uncertain publish outcomes are not automatically replayed.
Successful destinations and thread progress are preserved during retries.

Instagram and Threads can return HTTP 400 with subcode `2207003` when fetching
media for an unpublished container. SimplePost retries these specific download
timeouts on the original post up to three times, at least one minute apart.
The response must be an Instagram `create_media` failure with code -2 or a
Threads `create_child` or `create_parent` failure with code 1. Never classify
a timeout at the publish step as a safe retry. For Meta media failures,
`retry.scheduled` becomes true only after the queue update succeeds. Use
`post.id` and `account.id` to group attempts and check the final outcome.

Trace export sanitizes span names, attributes, events, links and resources before
OTLP/HTTP delivery. URL queries/fragments, Telegram bot-token paths, credential
fields and SQL statements are redacted; timing, status and trace correlation are
preserved. Existing telemetry is not retroactively sanitized by a deployment.

Browser uploads log a correlated fallback success or failure. Browser network
errors are labeled as network failures rather than assuming CORS is the cause.
Expected API 4xx responses retain actionable validation reasons and are logged as
warnings in the browser. Accounts-page error recovery includes an explicit page
reload; reports capture browser translation state to investigate DOM mutations.

Publishing failures, billing blocks, and credential upkeep are separate signals.
A dispatch span is marked failed only when a post or repost encounters a real
publishing failure. Expected billing stops are counted with the `blocked` outcome
and `simplepost.blocked_posts` / `simplepost.blocked_reposts` span attributes,
without marking the dispatch span as an error. Credential refresh counts remain
available as `simplepost.credential_refresh.failed`, `.refreshed`, and `.skipped`
span attributes and through `simplepost.credentials.refresh`. Alert on that metric
separately. Expired accounts without refresh tokens are blocked from background
refresh until reconnection; usable access tokens are retained until expiry.

Expected billing denials are logged at info level and remain countable by the
`MCP billing gate denied` / `MCP tool billing gate denied` body and HTTP 402 traces.
Clients receive a terminal, actionable denial. Do not include these in server-error
alerts. MCP transport rejections include safe reason codes and header-presence
flags, never bearer tokens, session IDs, or request contents.

Pino exception records include flat `errorType`, `errorMessage`, `errorCode`, and
`errorStack` attributes where available. API content-validation rejections include
bounded `validationIssues` and `validationIssueCount`. Scheduled validation
failures include the post ID. These fields preserve diagnostics when a backend
drops nested error objects.
