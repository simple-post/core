jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn() }));
import { recordBillingWebhook } from "@/lib/analytics/billing-events";
import { recordFunnelEvent } from "@/lib/analytics/events";

import type Stripe from "stripe";
const event = (type: string, object: Record<string, unknown>, live = true) =>
  ({ type, livemode: live, created: 1_790_000_000, data: { object } }) as unknown as Stripe.Event;
beforeEach(() => jest.clearAllMocks());
it("does not treat zero-paid or test invoices as positive revenue", async () => {
  await recordBillingWebhook(event("invoice.paid", { id: "zero", status: "paid", amount_paid: 0 }), "u");
  await recordBillingWebhook(event("invoice.paid", { amount_paid: 900 }, false), "u");
  expect(recordFunnelEvent).not.toHaveBeenCalled();
});
it("keeps an ended old subscription distinct from the current active account", async () => {
  await recordBillingWebhook(
    event("customer.subscription.deleted", { id: "sub_old", ended_at: 1_790_000_000 }),
    "u",
    "active",
  );
  expect(recordFunnelEvent).toHaveBeenCalledWith(
    "u",
    "subscription_ended",
    expect.objectContaining({ properties: { status: "active" } }),
  );
});

it("does not mislabel checkout totals as cash received", async () => {
  await recordBillingWebhook(
    event("checkout.session.expired", {
      id: "cs_expired",
      mode: "subscription",
      payment_status: "unpaid",
      amount_total: 1900,
    }),
    "u",
  );
  expect(recordFunnelEvent).toHaveBeenCalledWith(
    "u",
    "checkout_expired",
    expect.objectContaining({ properties: { status: "unpaid", plan: "unknown" } }),
  );
});

it("splits discounts and tax from receipts and labels promotions", async () => {
  await recordBillingWebhook(
    event("invoice.paid", {
      id: "in_promo",
      livemode: true,
      status: "paid",
      amount_paid: 720,
      currency: "usd",
      billing_reason: "subscription_cycle",
      customer: "cus_1",
      status_transitions: { paid_at: 1_790_000_000 },
      total_discount_amounts: [{ amount: 180 }],
      total_taxes: [{ amount: 60 }],
      parent: {
        type: "subscription_details",
        subscription_details: { subscription: "sub_1", metadata: { planKey: "basic" } },
      },
    }),
    "u",
  );
  expect(recordFunnelEvent).toHaveBeenCalledWith(
    "u",
    "invoice_paid",
    expect.objectContaining({
      key: "in_promo",
      properties: expect.objectContaining({ amountPaid: 720, amountDiscount: 180, amountTax: 60, promotion: true }),
    }),
  );
});

it("records a fully discounted plan invoice as a comp, not revenue", async () => {
  await recordBillingWebhook(
    event("invoice.paid", {
      id: "in_comp",
      livemode: true,
      status: "paid",
      amount_paid: 0,
      currency: "eur",
      billing_reason: "subscription_create",
      total_discount_amounts: [{ amount: 1900 }],
      parent: {
        type: "subscription_details",
        subscription_details: { subscription: "sub_2", metadata: { planKey: "advanced" } },
      },
    }),
    "u",
  );
  expect(recordFunnelEvent).toHaveBeenCalledTimes(1);
  expect(recordFunnelEvent).toHaveBeenCalledWith(
    "u",
    "invoice_comped",
    expect.objectContaining({
      key: "in_comp",
      properties: expect.objectContaining({ amountDiscount: 1900, plan: "advanced" }),
    }),
  );
});

it("records a full refund once per charge with the plan at the time", async () => {
  await recordBillingWebhook(
    event("charge.refunded", { id: "ch_1", refunded: true, amount_refunded: 450, currency: "usd" }),
    "u",
  );
  expect(recordFunnelEvent).toHaveBeenCalledWith("u", "refund_recorded", {
    key: "ch_1",
    channel: "billing",
    at: expect.any(Date),
    planAtTime: true,
    properties: { amountRefunded: 450, currency: "usd" },
  });
});

it("ignores charge refund events unless the charge was fully refunded", async () => {
  await recordBillingWebhook(
    event("charge.refunded", { id: "ch_1", refunded: false, amount_refunded: 100, currency: "usd" }),
    "u",
  );
  expect(recordFunnelEvent).not.toHaveBeenCalled();
});
