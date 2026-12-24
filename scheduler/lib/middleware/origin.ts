import type { NextRequest } from "next/server";

import { appSettings } from "@/lib/config/runtime";

/**
 * Accept requests without an Origin header (CLI/API clients) and same-origin
 * browser requests. Browser requests from any other origin fail closed.
 */
export function hasAllowedOrigin(req: Pick<NextRequest, "headers">): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;

  try {
    const appUrl = appSettings.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    return origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

// The local review browser uses loopback for private photos while OAuth uses
// the HTTPS callback domain. Only the configured fixture session may do this.
export function localReviewUser(headers: Headers) {
  if (
    process.env.NODE_ENV === "development" &&
    headers.get("origin") === "http://localhost:3000" &&
    headers.get("host") === "localhost:3000"
  )
    return process.env.LOCAL_SERIES_USER;
}
