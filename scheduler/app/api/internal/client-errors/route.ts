import { hostedPublic } from "../../../../hosted-config/public";
import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { requestErrorContext } from "@/lib/error-reporting";
import { createLogger, serializeError } from "@/lib/logger";
import { isBrowserExtensionError } from "@/lib/logger/browser-extension";
import { browserPagePath } from "@/lib/logger/browser-page";
import { getSession } from "@/lib/middleware/auth";

const log = createLogger("api:internal:client-errors");

const MAX_BODY_BYTES = 16_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 30;

const clientErrorSchema = z.object({
  level: z.enum(["error", "warn", "info"]).default("error"),
  message: z.string().max(500).default("Client error"),
  error: z.record(z.string(), z.unknown()).optional(),
  context: z.record(z.string(), z.unknown()).optional(),
  url: z.string().max(2000).optional(),
  userAgent: z.string().max(500).optional(),
  timestamp: z.string().max(80).optional(),
});

const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

function getStringField(value: Record<string, unknown> | undefined, key: string): string | undefined {
  const field = value?.[key];
  return typeof field === "string" ? field : undefined;
}

function getClientKey(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    req.headers.get("user-agent") ||
    "unknown"
  );
}

/**
 * Best-effort same-origin check. Browsers always send an `Origin` header on
 * cross-origin (and same-origin POST) requests, so a mismatched origin is a
 * strong signal of cross-site abuse. A missing Origin is allowed (e.g.
 * sendBeacon / non-browser callers); the IP rate limit and the server-side
 * ingress limits remain the backstop against spoofed direct requests.
 */
function isAllowedOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;

  try {
    const originHost = new URL(origin).host;
    const allowedHosts = new Set<string>([new URL(req.url).host]);
    const appUrl = hostedPublic.NEXT_PUBLIC_APP_URL;
    if (appUrl) {
      try {
        allowedHosts.add(new URL(appUrl).host);
      } catch {
        // Ignore a malformed NEXT_PUBLIC_APP_URL.
      }
    }
    return allowedHosts.has(originHost);
  } catch {
    return false;
  }
}

function clientPage(req: NextRequest, value?: string): URL | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
    if (url.origin !== new URL(req.url).origin) {
      const publicUrl = hostedPublic.NEXT_PUBLIC_APP_URL;
      if (!publicUrl || url.origin !== new URL(publicUrl).origin) return;
    }
    return new URL(browserPagePath(url.pathname), url.origin);
  } catch {
    // Older clients may omit the page or supply an invalid URL.
    return;
  }
}

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }

  bucket.count += 1;
  return bucket.count > RATE_LIMIT_MAX;
}

export async function POST(req: NextRequest) {
  if (!isAllowedOrigin(req)) {
    return new NextResponse(null, { status: 403 });
  }

  const clientKey = getClientKey(req);
  if (isRateLimited(clientKey)) {
    log.warn({ clientKey }, "Client error log rate limit exceeded");
    return new NextResponse(null, { status: 204 });
  }

  try {
    const bodyText = await req.text();
    if (bodyText.length > MAX_BODY_BYTES) {
      log.warn({ clientKey, bodyLength: bodyText.length }, "Rejected oversized client error payload");
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    const payload = clientErrorSchema.parse(JSON.parse(bodyText));
    if (isBrowserExtensionError(payload.error, payload.context)) {
      return new NextResponse(null, { status: 204 });
    }

    const session = await getSession(req).catch(() => null);
    const userId = session?.user?.id;
    const errorName = getStringField(payload.error, "name") || getStringField(payload.error, "type");
    const errorMessage = getStringField(payload.error, "message");
    const errorStack = getStringField(payload.error, "stack");
    const errorDigest = getStringField(payload.error, "digest") || getStringField(payload.context, "digest");

    const page = clientPage(req, payload.url);
    const logPayload = {
      ...requestErrorContext(req.headers, page?.pathname ?? new URL(req.url).pathname, req.method),
      surface: "web",
      errorSource: "browser",
      browserCritical: ["app.error-boundary", "app.global-error-boundary"].includes(
        getStringField(payload.context, "area") || "",
      ),
      userEmail: session?.user?.email,
      err: payload.error,
      // OpenTelemetry log exporters may omit nested Pino objects such as
      // `err`. Keep the structured object for stdout/Telegram and duplicate
      // the diagnostic fields as primitives so SigNoz retains them.
      errorName,
      errorMessage,
      errorStack,
      errorDigest,
      userId,
      clientKey,
      clientUrl: page?.href,
      clientUserAgent: payload.userAgent,
      clientTimestamp: payload.timestamp,
      client: {
        url: page?.href,
        userAgent: payload.userAgent,
        timestamp: payload.timestamp,
      },
      context: payload.context,
    };

    if (payload.level === "info") {
      log.info(logPayload, payload.message);
    } else if (payload.level === "warn") {
      log.warn(logPayload, payload.message);
    } else {
      log.error(logPayload, payload.message);
    }

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    log.warn({ err: serializeError(error), clientKey }, "Invalid client error payload");
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }
}
