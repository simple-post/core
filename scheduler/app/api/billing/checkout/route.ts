import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { assertCheckoutFits } from "@/lib/billing/capacity";
import { getBillingDisplayCurrencyFromHeaders } from "@/lib/billing/display-currency";
import { PLAN_KEYS, INTERVALS, isOffer, canRecoverSubscriptionPayment, getPlanByKey } from "@/lib/billing/plans";
import { getAppUrl, getOrCreateStripeCustomer, getStripe } from "@/lib/billing/stripe";
import { getBillingStatus } from "@/lib/billing/subscriptions";
import { verifiedPrice } from "@/lib/billing/verify-price";
import { env } from "@/lib/env";
import { serverMessage } from "@/lib/i18n/server";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { BadRequestError, NotFoundError, handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

const checkoutSchema = z.object({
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
  let offer: { plan: string; interval: string } | undefined;
  let measurementUserId: string | null = null;
  try {
    if (env.SELF_HOSTED) {
      throw new NotFoundError(serverMessage("Billing is disabled on this self-hosted instance"));
    }

    const session = await requireBrowserSession(req);
    measurementUserId = session.user.id;
    const body = checkoutSchema.parse(await readJsonBody(req));
    const plan = getPlanByKey(body.planKey);
    const interval = body.interval;
    if (!plan || !isOffer(plan.key, interval)) {
      throw new BadRequestError(serverMessage("Unknown plan"));
    }

    offer = { plan: plan.key, interval };
    const billing = await getBillingStatus(session.user.id);
    const appUrl = getAppUrl();
    if (canRecoverSubscriptionPayment(billing.subscription)) {
      return NextResponse.json({ url: `${appUrl}/billing` });
    }

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: {
        id: true,
        email: true,
        name: true,
        stripeCustomerId: true,
      },
    });

    if (!user) {
      throw new BadRequestError(serverMessage("User not found"));
    }

    if (billing.accessType === "stripe") {
      return NextResponse.json({ url: `${appUrl}/billing/plans` });
    }

    await assertCheckoutFits(user.id, billing, plan);
    const stripe = getStripe();
    const price = await verifiedPrice(stripe, plan, interval);
    const customerId = await getOrCreateStripeCustomer(user);

    // Stripe discounts the entire annual invoice for a repeating coupon. Only
    // hide code entry for customers with an unused monthly return offer.
    let allowPromotionCodes = true;
    if (interval === "yearly" && user.stripeCustomerId === customerId) {
      const codes = await stripe.promotionCodes.list({
        customer: customerId,
        code: "TRYSIMPLE50",
        active: true,
        limit: 1,
      });
      allowPromotionCodes = codes.data.length === 0;
    }
    const checkoutSession = await stripe.checkout.sessions.create({
      mode: "subscription",
      integration_identifier: "simplepost_jphtznym",
      ...(plan.stripePriceEnv.includes("_MONTHLY_")
        ? { currency: getBillingDisplayCurrencyFromHeaders(req.headers) }
        : {}),
      customer: customerId,
      client_reference_id: user.id,
      line_items: [
        {
          price,
          quantity: 1,
        },
      ],
      allow_promotion_codes: allowPromotionCodes,
      billing_address_collection: "auto",
      customer_update: {
        address: "auto",
        name: "auto",
      },
      metadata: {
        userId: user.id,
        planKey: plan.key,
        interval,
      },
      subscription_data: {
        metadata: {
          userId: user.id,
          planKey: plan.key,
          interval,
        },
      },
      success_url: `${appUrl}/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/subscribe?checkout=cancelled&plan=${encodeURIComponent(plan.key)}&interval=${interval}`,
    });

    if (!checkoutSession.url) {
      throw new BadRequestError(serverMessage("Stripe did not return a Checkout URL"));
    }

    await recordFunnelEvent(session.user.id, "checkout_created", {
      key: checkoutSession.id,
      channel: "billing",
      properties: { plan: plan.key, interval },
    });
    return NextResponse.json({ url: checkoutSession.url, checkoutStarted: true });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "checkout_failed", {
        channel: "billing",
        properties: { ...offer, reason: measurementFailure(error) },
      });
    return handleApiError(error, req);
  }
}
