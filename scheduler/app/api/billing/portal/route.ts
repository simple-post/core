import { hostedConfig } from "../../../../hosted-config/runtime";
import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { canRecoverSubscriptionPayment } from "@/lib/billing/plans";
import { getAppUrl, getOrCreateStripeCustomer, getStripe } from "@/lib/billing/stripe";
import { env } from "@/lib/env";
import { serverMessage } from "@/lib/i18n/server";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { BadRequestError, ForbiddenError, NotFoundError, handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

const portalSchema = z.object({
  purpose: z.enum(["manage", "invoices", "recover"]).optional(),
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
    const parsed = portalSchema.safeParse(await readJsonBody(req));
    const purpose = parsed.success ? (parsed.data.purpose ?? "manage") : "manage";
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: {
        id: true,
        email: true,
        name: true,
        stripeCustomerId: true,
        subscription: {
          select: {
            stripeCustomerId: true,
            stripeSubscriptionId: true,
            status: true,
          },
        },
      },
    });

    if (!user) {
      throw new BadRequestError(serverMessage("User not found"));
    }

    let customerId = user.stripeCustomerId ?? user.subscription?.stripeCustomerId;
    const billingUrl = `${getAppUrl()}/billing`;
    const stripe = getStripe();
    let updatePaymentMethod = false;
    if (purpose === "recover") {
      const subscription = user.subscription;
      if (!customerId || !subscription?.stripeSubscriptionId || !canRecoverSubscriptionPayment(subscription)) {
        return NextResponse.json({ url: billingUrl });
      }

      const current = await stripe.subscriptions.retrieve(subscription.stripeSubscriptionId, {
        expand: ["latest_invoice"],
      });
      const subscriptionCustomer = typeof current.customer === "string" ? current.customer : current.customer.id;
      if (subscriptionCustomer !== customerId) throw new ForbiddenError(serverMessage("Forbidden"));

      updatePaymentMethod = canRecoverSubscriptionPayment({
        status: current.status,
        stripeSubscriptionId: current.id,
      });
      const invoice = current.latest_invoice;
      if (updatePaymentMethod && invoice && typeof invoice !== "string") {
        const invoiceCustomer = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
        if (
          invoiceCustomer === customerId &&
          invoice.status === "open" &&
          invoice.amount_remaining > 0 &&
          invoice.hosted_invoice_url
        ) {
          return NextResponse.json({ url: invoice.hosted_invoice_url });
        }
      }
    } else {
      customerId = await getOrCreateStripeCustomer({
        id: user.id,
        email: user.email,
        name: user.name,
        stripeCustomerId: customerId,
      });
    }
    const portalSession = await stripe.billingPortal.sessions.create({
      ...(hostedConfig.STRIPE_BILLING_PORTAL_CONFIGURATION_ID
        ? { configuration: hostedConfig.STRIPE_BILLING_PORTAL_CONFIGURATION_ID }
        : {}),
      customer: customerId,
      return_url: purpose === "invoices" ? `${billingUrl}?portal=invoices` : billingUrl,
      ...(updatePaymentMethod
        ? {
            flow_data: {
              type: "payment_method_update" as const,
              after_completion: { type: "redirect" as const, redirect: { return_url: billingUrl } },
            },
          }
        : {}),
    });

    return NextResponse.json({ url: portalSession.url });
  } catch (error) {
    return handleApiError(error, req);
  }
}
