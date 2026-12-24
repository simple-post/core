import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { paidConversion } from "@/lib/analytics/paid-conversion";
import { getBillingDisplayCurrencyFromHeaders } from "@/lib/billing/display-currency";
import { getStripe } from "@/lib/billing/stripe";
import { getBillingStatus, syncCheckoutSession } from "@/lib/billing/subscriptions";
import { env } from "@/lib/env";
import { serverMessage } from "@/lib/i18n/server";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { BadRequestError, ForbiddenError, NotFoundError, handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

const finalizeCheckoutSchema = z.object({
  sessionId: z.string().min(1),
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

    const browserSession = await requireBrowserSession(req);
    const parsed = finalizeCheckoutSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) {
      throw new BadRequestError(serverMessage("Missing Checkout Session"));
    }

    const checkoutSession = await getStripe().checkout.sessions.retrieve(parsed.data.sessionId);
    const checkoutUserId = checkoutSession.metadata?.userId || checkoutSession.client_reference_id;
    if (checkoutUserId !== browserSession.user.id) {
      throw new ForbiddenError(serverMessage("Checkout Session does not belong to this account"));
    }
    if (checkoutSession.mode !== "subscription") {
      throw new BadRequestError(serverMessage("Checkout Session is not a subscription"));
    }

    await syncCheckoutSession(checkoutSession);

    const billing = await getBillingStatus(browserSession.user.id);
    const currency = billing.subscription?.currency;
    const displayCurrency =
      billing.accessType === "stripe" && (currency === "eur" || currency === "usd")
        ? currency
        : getBillingDisplayCurrencyFromHeaders(req.headers);
    return NextResponse.json(
      { ...billing, displayCurrency, analyticsConversion: paidConversion(checkoutSession) },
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
