import type Stripe from "stripe";

/**
 * Whether the subscription stops at the end of the current period. Stripe's
 * flexible billing records a portal cancellation as a `cancel_at` date and
 * leaves `cancel_at_period_end` false.
 */
export function cancelsAtPeriodEnd(
  subscription: Pick<Stripe.Subscription, "cancel_at_period_end" | "cancel_at" | "items">,
): boolean {
  if (subscription.cancel_at_period_end) return true;
  const periodEnd = subscription.items.data[0]?.current_period_end;
  return Boolean(subscription.cancel_at && periodEnd && subscription.cancel_at <= periodEnd);
}
