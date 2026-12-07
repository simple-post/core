import { env } from "@/lib/env";

import { recordFunnelEvent } from "./events";

import type { XApiRequest } from "@simple-post/sdk";

/**
 * X API list prices in USD, checked against https://docs.x.com/x-api/getting-started/pricing
 * on 7 December 2026. Keep docs/analytics/marketing-operations.sql in step when they change.
 */
export const X_REQUEST_PRICES_USD = {
  postCreate: 0.015,
  postCreateWithUrl: 0.2,
  repost: 0.015,
  userLookup: 0.01,
  analyticsReadPerResource: 0.005,
} as const;

/** The stop rule: pause expanding X as a hook when X cost reaches this share of net plan revenue. */
export const X_COST_STOP_SHARE = 0.3;

export function estimatedXRequestCostUsd(request: Pick<XApiRequest, "endpoint" | "hasUrl" | "resources">): number {
  const prices = X_REQUEST_PRICES_USD;
  if (request.endpoint === "post_create") return request.hasUrl ? prices.postCreateWithUrl : prices.postCreate;
  if (request.endpoint === "repost") return prices.repost;
  if (request.endpoint === "user_lookup") return prices.userLookup;
  return prices.analyticsReadPerResource * (request.resources ?? 0);
}

/**
 * Attach request metering to options built for one connected account. Every request X
 * answers is stored once with the plan held at that moment. Founder and other internal
 * accounts are kept and flagged, so the X bill can be reconciled in full.
 */
export function meterXRequests<T extends { x?: object }>(options: T, userId: string): T {
  if (env.SELF_HOSTED || !options.x) return options;
  (options.x as { onApiRequest?: (request: XApiRequest) => Promise<void> }).onApiRequest = (request) =>
    recordFunnelEvent(userId, "x_api_request", {
      channel: "api",
      internalAccounts: "flag",
      planAtTime: true,
      properties: {
        endpoint: request.endpoint,
        outcome: request.outcome,
        ...(request.hasUrl === undefined ? {} : { hasUrl: request.hasUrl }),
        ...(request.resources === undefined ? {} : { resources: request.resources }),
      },
    });
  return options;
}
