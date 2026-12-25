import { NextRequest } from "next/server";

import { POST as changePlan } from "@/app/api/billing/change-plan/route";
import { POST as checkout } from "@/app/api/billing/checkout/route";
import { POST as portal } from "@/app/api/billing/portal/route";
import { getStripe, getOrCreateStripeCustomer } from "@/lib/billing/stripe";
import { getBillingStatus } from "@/lib/billing/subscriptions";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/analytics/events", () => ({
  measurementFailure: jest.fn(),
  recordFunnelEvent: jest.fn(),
}));
jest.mock("@/lib/billing/stripe", () => ({
  getAppUrl: () => "https://app.example.invalid",
  getStripe: jest.fn(),
  getOrCreateStripeCustomer: jest.fn(),
}));
jest.mock("@/lib/billing/subscriptions", () => ({ getBillingStatus: jest.fn(), syncStripeSubscription: jest.fn() }));
jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: jest.fn() }, teamWorkspace: { findMany: jest.fn() } },
}));

const appBilling = "https://app.example.invalid/billing";
const invoiceUrl = "https://invoice.stripe.com/i/fixture";
const portalUrl = "https://billing.stripe.com/p/session/fixture";
const subscription = {
  status: "past_due",
  stripeCustomerId: "cus_fixture",
  stripeSubscriptionId: "sub_fixture",
};
const invoice = {
  status: "open",
  customer: "cus_fixture",
  hosted_invoice_url: invoiceUrl,
  amount_remaining: 1900,
};
const retrieve = jest.fn();
const createPortal = jest.fn();
const createCheckout = jest.fn();

function request(route: string, data: object) {
  return new NextRequest(`https://app.example.invalid/api/billing/${route}`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: "fixture" } } as never);
  jest.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "fixture",
    stripeCustomerId: null,
    subscription,
  } as never);
  jest.mocked(getStripe).mockReturnValue({
    subscriptions: { retrieve },
    billingPortal: { sessions: { create: createPortal } },
    checkout: { sessions: { create: createCheckout } },
  } as never);
  jest.mocked(getOrCreateStripeCustomer).mockResolvedValue("cus_fixture");
  createPortal.mockResolvedValue({ url: portalUrl });
  retrieve.mockResolvedValue({
    id: "sub_fixture",
    status: "past_due",
    customer: "cus_fixture",
    latest_invoice: invoice,
  });
});

it.each(["past_due", "unpaid", "incomplete"])("routes %s checkout to the existing subscription", async (status) => {
  jest.mocked(getBillingStatus).mockResolvedValue({
    accessType: null,
    subscription: { ...subscription, status },
  } as never);
  const response = await checkout(request("checkout", { planKey: "basic" }));
  expect(await response.json()).toEqual({ url: appBilling });
  expect(createCheckout).not.toHaveBeenCalled();
  expect(getOrCreateStripeCustomer).not.toHaveBeenCalled();
});

it("keeps the active subscriber checkout shortcut", async () => {
  jest.mocked(getBillingStatus).mockResolvedValue({
    accessType: "stripe",
    subscription: { ...subscription, status: "active" },
  } as never);
  const response = await checkout(request("checkout", { planKey: "basic" }));
  expect(await response.json()).toEqual({ url: `${appBilling}/plans` });
  expect(createCheckout).not.toHaveBeenCalled();
});

it.each(["canceled", "incomplete_expired"])("allows a new checkout after a %s subscription", async (status) => {
  const env = jest.replaceProperty(process, "env", { ...process.env, STRIPE_BASIC_PRICE_ID: "price_basic_fixture" });
  try {
    jest.mocked(getBillingStatus).mockResolvedValue({
      accessType: null,
      subscription: { ...subscription, status },
    } as never);
    createCheckout.mockResolvedValue({ id: "cs_fixture", url: "https://checkout.stripe.com/c/pay/fixture" });
    const response = await checkout(request("checkout", { planKey: "basic" }));
    expect(await response.json()).toEqual({
      url: "https://checkout.stripe.com/c/pay/fixture",
      checkoutStarted: true,
    });
    expect(createCheckout).toHaveBeenCalledTimes(1);
    expect(createCheckout).toHaveBeenCalledWith(expect.objectContaining({ allow_promotion_codes: true }));
  } finally {
    env.restore();
  }
});

it("routes the account to its outstanding invoice without creating a checkout or portal session", async () => {
  const response = await portal(request("portal", { purpose: "recover" }));
  expect(await response.json()).toEqual({ url: invoiceUrl });
  expect(retrieve).toHaveBeenCalledWith("sub_fixture", { expand: ["latest_invoice"] });
  expect(getOrCreateStripeCustomer).not.toHaveBeenCalled();
  expect(createPortal).not.toHaveBeenCalled();
});

it.each([
  { ...invoice, status: "paid" },
  { ...invoice, amount_remaining: 0 },
  { ...invoice, customer: "cus_other" },
  { ...invoice, hosted_invoice_url: null },
])("opens the payment-method flow when the latest invoice cannot be paid", async (latestInvoice) => {
  retrieve.mockResolvedValue({
    id: "sub_fixture",
    status: "past_due",
    customer: { id: "cus_fixture" },
    latest_invoice: latestInvoice,
  });
  const response = await portal(request("portal", { purpose: "recover" }));
  expect(await response.json()).toEqual({ url: portalUrl });
  expect(createPortal).toHaveBeenCalledWith(
    expect.objectContaining({
      customer: "cus_fixture",
      return_url: appBilling,
      flow_data: {
        type: "payment_method_update",
        after_completion: { type: "redirect", redirect: { return_url: appBilling } },
      },
    }),
  );
});

it("rejects a subscription Stripe associates with another customer", async () => {
  retrieve.mockResolvedValue({
    id: "sub_fixture",
    status: "past_due",
    customer: "cus_other",
    latest_invoice: invoice,
  });
  const response = await portal(request("portal", { purpose: "recover" }));
  expect(response.status).toBe(403);
  expect(createPortal).not.toHaveBeenCalled();
});

it("opens the regular portal if Stripe already recovered the subscription", async () => {
  retrieve.mockResolvedValue({
    id: "sub_fixture",
    status: "active",
    customer: "cus_fixture",
    latest_invoice: invoice,
  });
  const response = await portal(request("portal", { purpose: "recover" }));
  expect(await response.json()).toEqual({ url: portalUrl });
  expect(createPortal.mock.calls[0][0]).not.toHaveProperty("flow_data");
});

it("keeps the existing invoices portal return URL", async () => {
  const response = await portal(request("portal", { purpose: "invoices" }));
  expect(await response.json()).toEqual({ url: portalUrl });
  expect(retrieve).not.toHaveBeenCalled();
  expect(createPortal).toHaveBeenCalledWith(expect.objectContaining({ return_url: `${appBilling}?portal=invoices` }));
});

describe("new price catalog", () => {
  const update = jest.fn();
  const listCodes = jest.fn();
  beforeEach(() => {
    process.env.PRICING_V2_ENABLED = "true";
    process.env.STRIPE_STARTER_YEARLY_PRICE_ID = "price_starter_year";
    jest.mocked(getStripe).mockReturnValue({
      prices: {
        retrieve: async () => ({
          active: true,
          unit_amount: 9000,
          currency: "usd",
          currency_options: { eur: { unit_amount: 9000 } },
          billing_scheme: "per_unit",
          recurring: { interval: "year", interval_count: 1, usage_type: "licensed" },
        }),
      },
      subscriptions: { retrieve, update },
      promotionCodes: { list: listCodes },
      checkout: { sessions: { create: createCheckout } },
    } as never);
  });
  afterEach(() => {
    delete process.env.PRICING_V2_ENABLED;
    delete process.env.STRIPE_STARTER_YEARLY_PRICE_ID;
  });
  it.each([
    { accountCount: 6, teams: [], expected: "accounts" },
    { accountCount: 1, teams: [{ id: "team", members: [] }], expected: "workspaces" },
  ])("blocks over-cap $expected before starting Stripe checkout", async ({ accountCount, teams, expected }) => {
    jest.mocked(prisma.teamWorkspace.findMany).mockResolvedValue(teams as never);
    jest
      .mocked(getBillingStatus)
      .mockResolvedValue({ active: true, accessType: "trial", usage: { connectedAccounts: accountCount } } as never);
    const response = await checkout(request("checkout", { planKey: "starter", interval: "yearly" }));
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain(expected);
    expect(getOrCreateStripeCustomer).not.toHaveBeenCalled();
    expect(createCheckout).not.toHaveBeenCalled();
  });
  it("carries a yearly selection to both checkout and subscription metadata", async () => {
    jest.mocked(prisma.teamWorkspace.findMany).mockResolvedValue([]);
    jest
      .mocked(getBillingStatus)
      .mockResolvedValue({ active: true, accessType: "trial", usage: { connectedAccounts: 5 } } as never);
    createCheckout.mockResolvedValue({ id: "cs_fixture", url: "https://checkout.stripe.com/fixture" });
    const response = await checkout(request("checkout", { planKey: "starter", interval: "yearly", price: 1 }));
    expect(response.status).toBe(200);
    const metadata = { userId: "fixture", planKey: "starter", interval: "yearly" };
    expect(createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        currency: "usd",
        line_items: [{ price: "price_starter_year", quantity: 1 }],
        metadata,
        subscription_data: { metadata },
        cancel_url: expect.stringContaining("plan=starter&interval=yearly"),
      }),
    );
  });
  it.each([true, false])("limits yearly checkout only for a customer with a return code (%s)", async (eligible) => {
    jest.mocked(prisma.teamWorkspace.findMany).mockResolvedValue([]);
    jest.mocked(prisma.user.findUnique).mockResolvedValue({ id: "fixture", stripeCustomerId: "cus_fixture" } as never);
    jest.mocked(getBillingStatus).mockResolvedValue({
      active: false,
      accessType: null,
      usage: { connectedAccounts: 1 },
      subscription: { ...subscription, status: "canceled" },
    } as never);
    listCodes.mockResolvedValue({ data: eligible ? [{ code: "TRYSIMPLE50" }] : [] });
    createCheckout.mockResolvedValue({ id: "cs_fixture", url: "https://checkout.stripe.com/fixture" });
    const response = await checkout(request("checkout", { planKey: "starter", interval: "yearly" }));
    expect(response.status).toBe(200);
    expect(listCodes).toHaveBeenCalledWith({ customer: "cus_fixture", code: "TRYSIMPLE50", active: true, limit: 1 });
    expect(createCheckout).toHaveBeenCalledWith(expect.objectContaining({ allow_promotion_codes: !eligible }));
  });

  it("does not apply the monthly offer to an annual invoice when changing plans", async () => {
    jest.mocked(getBillingStatus).mockResolvedValue({
      active: true,
      accessType: "stripe",
      plan: { key: "starter" },
      subscription: { ...subscription, status: "active", interval: "monthly", currency: "eur" },
    } as never);
    retrieve.mockResolvedValue({
      id: "sub_fixture",
      items: { data: [{ id: "si_1" }] },
      discounts: [{ source: { coupon: "simplepost_return_50_3m_2026" } }],
    });
    const response = await changePlan(request("change-plan", { planKey: "starter", interval: "yearly" }));
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain("three-month discount");
    expect(update).not.toHaveBeenCalled();
  });

  it("updates the existing item for a cadence-only change", async () => {
    jest.mocked(getBillingStatus).mockResolvedValue({
      active: true,
      accessType: "stripe",
      plan: { key: "starter" },
      subscription: { ...subscription, status: "active", interval: "monthly", currency: "eur" },
    } as never);
    retrieve.mockResolvedValue({ id: "sub_fixture", items: { data: [{ id: "si_1" }] } });
    update.mockResolvedValue({ id: "sub_fixture" });
    const response = await changePlan(request("change-plan", { planKey: "starter", interval: "yearly" }));
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(
      "sub_fixture",
      expect.objectContaining({
        items: [{ id: "si_1", price: "price_starter_year" }],
        payment_behavior: "error_if_incomplete",
        metadata: expect.objectContaining({ interval: "yearly" }),
      }),
    );
  });
  it("does not accept a discontinued offer", async () => {
    const response = await checkout(request("checkout", { planKey: "basic" }));
    expect(response.status).toBe(400);
    expect(createCheckout).not.toHaveBeenCalled();
  });
});
