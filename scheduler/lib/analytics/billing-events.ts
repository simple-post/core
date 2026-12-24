import { cancelsAtPeriodEnd } from "@/lib/billing/scheduled-cancellation";

import { recordFunnelEvent } from "./events";
import { invoiceOffer, subscriptionPayment } from "./first-payment";

import type Stripe from "stripe";

const sum = (values: Array<{ amount: number }> | null | undefined) =>
  (values ?? []).reduce((total, value) => total + (value.amount ?? 0), 0);

/** Discount and tax split out of an invoice, so cash, promotions and net revenue are not mixed. */
export function invoiceAdjustments(invoice: Stripe.Invoice) {
  const amountDiscount = sum(invoice.total_discount_amounts);
  return { amountDiscount, amountTax: sum(invoice.total_taxes), promotion: amountDiscount > 0 };
}

/** A paid-plan invoice fully covered by a discount: complimentary access, not revenue. */
function compedInvoice(invoice: Stripe.Invoice) {
  const details = invoice.parent?.type === "subscription_details" ? invoice.parent.subscription_details : null;
  if (!invoice.livemode || invoice.status !== "paid" || invoice.amount_paid !== 0 || !details?.subscription)
    return null;
  const { amountDiscount } = invoiceAdjustments(invoice);
  return amountDiscount > 0 ? { amountDiscount, planKey: details.metadata?.planKey } : null;
}

async function* chargeRefunds(charge: Stripe.Charge) {
  if (charge.refunds && !charge.refunds.has_more) {
    yield* charge.refunds.data;
    return;
  }
  const { getStripe } = await import("@/lib/billing/stripe");
  yield* getStripe().refunds.list({ charge: charge.id, limit: 100 });
}

/** Signed webhook facts only. Renewals, failed attempts and zero-value invoices stay distinct. */
export async function recordBillingWebhook(event: Stripe.Event, userId: string | undefined, canonicalStatus?: string) {
  if (!event.livemode || !userId) return;
  const at = new Date(event.created * 1000);
  if (event.type.startsWith("invoice.")) {
    const invoice = event.data.object as Stripe.Invoice;
    if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded") {
      const payment = subscriptionPayment(invoice);
      if (payment)
        await recordFunnelEvent(userId, "invoice_paid", {
          key: payment.stripeInvoiceId,
          channel: "billing",
          at: payment.paidAt,
          properties: {
            amountPaid: payment.amountPaid,
            ...invoiceAdjustments(invoice),
            currency: payment.currency,
            plan: payment.planKey ?? "unknown",
            interval: invoiceOffer(invoice).interval,
            billingReason: invoice.billing_reason,
          },
        });
      const comped = payment ? null : compedInvoice(invoice);
      if (comped)
        await recordFunnelEvent(userId, "invoice_comped", {
          key: invoice.id,
          channel: "billing",
          at,
          properties: {
            amountDiscount: comped.amountDiscount,
            currency: invoice.currency,
            ...invoiceOffer(invoice),
            billingReason: invoice.billing_reason,
          },
        });
    }
    if (event.type === "invoice.payment_failed" || event.type === "invoice.payment_action_required") {
      await recordFunnelEvent(userId, "invoice_payment_failed", {
        key: `${invoice.id}:${invoice.attempt_count}:${event.type}`,
        channel: "billing",
        at,
        properties: {
          reason: event.type === "invoice.payment_action_required" ? "action_required" : "payment_failed",
          attempt: invoice.attempt_count,
          ...invoiceOffer(invoice),
          currency: invoice.currency,
        },
      });
    }
  } else
    switch (event.type) {
      case "refund.updated":
      case "charge.refunded": {
        // The charge total is cumulative. Deduplicate individual successful refunds across
        // repeated notifications, pending settlement, and a final refund of the balance.
        const refunds = event.type === "refund.updated" ? [event.data.object] : chargeRefunds(event.data.object);
        for await (const refund of refunds) {
          if (refund.status !== "succeeded" || refund.amount <= 0) continue;
          await recordFunnelEvent(userId, "refund_recorded", {
            key: refund.id,
            channel: "billing",
            at: new Date(refund.created * 1000),
            planAtTime: true,
            properties: { amountRefunded: refund.amount, currency: refund.currency },
          });
        }
        break;
      }
      case "checkout.session.async_payment_failed":
      case "checkout.session.async_payment_succeeded": {
        const checkout = event.data.object as Stripe.Checkout.Session;
        if (checkout.mode === "subscription")
          await recordFunnelEvent(
            userId,
            event.type === "checkout.session.async_payment_failed"
              ? "checkout_payment_failed"
              : "checkout_payment_succeeded",
            {
              key: checkout.id,
              channel: "billing",
              at,
              properties: {
                status: checkout.payment_status,
                plan: checkout.metadata?.planKey,
                interval: checkout.metadata?.interval,
                currency: checkout.currency,
              },
            },
          );

        break;
      }
      case "checkout.session.completed":
      case "checkout.session.expired": {
        const checkout = event.data.object as Stripe.Checkout.Session;
        if (checkout.mode !== "subscription") return;
        await recordFunnelEvent(
          userId,
          event.type === "checkout.session.completed" ? "checkout_completed" : "checkout_expired",
          {
            key: checkout.id,
            channel: "billing",
            at,
            properties: {
              status: checkout.payment_status,
              interval: checkout.metadata?.interval,
              currency: checkout.currency,
              plan: checkout.metadata?.planKey ?? "unknown",
            },
          },
        );

        break;
      }
      default: {
        if (event.type.startsWith("customer.subscription.")) {
          const subscription = event.data.object as Stripe.Subscription;
          if (event.type === "customer.subscription.deleted") {
            await recordFunnelEvent(userId, "subscription_ended", {
              key: subscription.id,
              channel: "billing",
              at: new Date((subscription.ended_at ?? event.created) * 1000),
              properties: {
                status: canonicalStatus ?? "unknown",
                plan: subscription.metadata?.planKey,
                interval: subscription.metadata?.interval,
              },
            });
          } else if (cancelsAtPeriodEnd(subscription)) {
            await recordFunnelEvent(userId, "subscription_cancel_requested", {
              key: `${subscription.id}:${subscription.canceled_at ?? event.created}`,
              channel: "billing",
              at,
              properties: {
                status: canonicalStatus ?? "unknown",
                plan: subscription.metadata?.planKey,
                interval: subscription.metadata?.interval,
              },
            });
          }
        }
      }
    }
}
