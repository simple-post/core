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

const refund = { id: "re_1", status: "succeeded", amount: 100, currency: "usd", created: 1_790_000_000 };
it("counts a partial refund and a final balance by refund ID without summing the cumulative charge", async () => {
  const charge = { id: "ch_1", refunded: false, amount_refunded: 100, refunds: { has_more: false, data: [refund] } };
  await recordBillingWebhook(event("charge.refunded", charge), "u");
  await recordBillingWebhook(
    event("charge.refunded", {
      ...charge,
      refunded: true,
      amount_refunded: 450,
      refunds: { has_more: false, data: [refund, { ...refund, id: "re_2", amount: 350 }] },
    }),
    "u",
  );
  expect(recordFunnelEvent).toHaveBeenCalledTimes(3);
  for (const [i, key, amount] of [
    [1, "re_1", 100],
    [2, "re_1", 100],
    [3, "re_2", 350],
  ] as const) {
    expect(recordFunnelEvent).toHaveBeenNthCalledWith(i, "u", "refund_recorded", {
      key,
      channel: "billing",
      at: new Date(refund.created * 1000),
      planAtTime: true,
      properties: { amountRefunded: amount, currency: "usd" },
    });
  }
});
it("counts pending refunds only after confirmation", async () => {
  await recordBillingWebhook(event("refund.updated", { ...refund, status: "pending" }), "u");
  await recordBillingWebhook(event("refund.updated", { ...refund, status: "failed" }), "u");
  expect(recordFunnelEvent).not.toHaveBeenCalled();
  await recordBillingWebhook(event("refund.updated", refund), "u");
  expect(recordFunnelEvent).toHaveBeenCalledWith("u", "refund_recorded", expect.objectContaining({ key: "re_1" }));
});

it("records a cancellation request that Stripe stores only as an end date", async () => {
  const items = { data: [{ current_period_end: 1_795_000_000 }] };
  await recordBillingWebhook(
    event("customer.subscription.updated", {
      id: "sub_1",
      canceled_at: 1_790_000_000,
      cancel_at: 1_795_000_000,
      cancel_at_period_end: false,
      items,
    }),
    "user-1",
    "active",
  );
  expect(recordFunnelEvent).toHaveBeenCalledWith(
    "user-1",
    "subscription_cancel_requested",
    expect.objectContaining({ key: "sub_1:1790000000" }),
  );
});
