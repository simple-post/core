import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { recordFunnelEvent } from "@/lib/analytics/events";
import { assertFits } from "@/lib/billing/capacity";
import { getBillingDisplayCurrencyFromHeaders } from "@/lib/billing/display-currency";
import { PLAN_KEYS, INTERVALS, isOffer, getPlanByKey } from "@/lib/billing/plans";
import { getStripe } from "@/lib/billing/stripe";
import { getBillingErrorLogContext, getBillingStatus, syncStripeSubscription } from "@/lib/billing/subscriptions";
import { verifiedPrice } from "@/lib/billing/verify-price";
import { env } from "@/lib/env";
import { serverMessage } from "@/lib/i18n/server";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { BadRequestError, NotFoundError, PaymentRequiredError, handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

const changePlanSchema = z.object({
  planKey: z.enum(PLAN_KEYS),
  interval: z.enum(INTERVALS).default("monthly"),
});

async function readJsonBody(req: NextRequest) {
  try {
    return await req.json();
  } catch {
    return {};
  }
}

export async function POST(req: NextRequest) {
  try {
    if (env.SELF_HOSTED) {
      throw new NotFoundError(serverMessage("Billing is disabled on this self-hosted instance"));
    }

    const session = await requireBrowserSession(req);
    const parsed = changePlanSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      throw new BadRequestError(serverMessage("Choose a valid plan"));
    }

    const plan = getPlanByKey(parsed.data.planKey);
    const interval = parsed.data.interval;
    if (!plan || !isOffer(plan.key, interval)) {
      throw new BadRequestError(serverMessage("Unknown plan"));
    }

    const billing = await getBillingStatus(session.user.id);
    const subscriptionId = billing.subscription?.stripeSubscriptionId;
    if (billing.accessType !== "stripe" || !billing.active || !subscriptionId) {
      throw new PaymentRequiredError(
        serverMessage("An active subscription is required to change plans"),
        await getBillingErrorLogContext(session.user.id, { action: "change_paid_plan" }),
      );
    }

    const currency = billing.subscription?.currency;
    const displayCurrency =
      billing.accessType === "stripe" && (currency === "eur" || currency === "usd")
        ? currency
        : getBillingDisplayCurrencyFromHeaders(req.headers);
    const targetPriceId = await verifiedPrice(getStripe(), plan, interval);

    if (billing.subscription?.stripePriceId === targetPriceId && billing.plan?.key === plan.key) {
      return NextResponse.json(
        { ...billing, displayCurrency },
        {
          headers: {
            "Cache-Control": "private, no-store",
          },
        },
      );
    }

    if (billing.plan?.key !== plan.key) await assertFits(session.user.id, billing, plan);
    const stripe = getStripe();
    const stripeSubscription = await stripe.subscriptions.retrieve(subscriptionId, {
      expand: ["items.data.price.product", "discounts"],
    });
    const subscriptionItem = stripeSubscription.items.data[0];
    if (!subscriptionItem || stripeSubscription.items.data.length !== 1) {
      throw new BadRequestError(serverMessage("Subscription has no billable item"));
    }

    // Stripe carries active discounts across plan changes, including monthly
    // to annual switches. Never drop a customer's discount without warning.
    if (
      interval === "yearly" &&
      stripeSubscription.discounts?.some((discount) => {
        if (typeof discount === "string") return false;
        const coupon = discount.source.coupon;
        return (typeof coupon === "string" ? coupon : coupon?.id) === "simplepost_return_50_3m_2026";
      })
    ) {
      throw new BadRequestError(serverMessage("You can switch to yearly billing when your three-month discount ends."));
    }

    const updatedSubscription = await stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: false,
      expand: ["items.data.price.product"],
      items: [
        {
          id: subscriptionItem.id,
          price: targetPriceId,
        },
      ],
      metadata: {
        ...stripeSubscription.metadata,
        userId: session.user.id,
        planKey: plan.key,
        interval,
      },
      payment_behavior: "error_if_incomplete",
      proration_behavior: "create_prorations",
    });

    await syncStripeSubscription(updatedSubscription, session.user.id);

    await recordFunnelEvent(session.user.id, "plan_changed", {
      channel: "billing",
      properties: {
        plan: plan.key,
        interval,
        previousPlan: billing.plan?.key,
        previousInterval: billing.subscription?.interval,
      },
    });
    const updatedBilling = await getBillingStatus(session.user.id);
    return NextResponse.json(
      { ...updatedBilling, displayCurrency },
      {
        headers: {
          "Cache-Control": "private, no-store",
        },
      },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
