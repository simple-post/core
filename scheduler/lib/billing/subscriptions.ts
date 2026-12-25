import { Prisma } from "@prisma/client";

import { recordFunnelEvent } from "@/lib/analytics/events";
import {
  monthlyWindow,
  resolvePrice,
  type Interval,
  ACTIVE_SUBSCRIPTION_STATUSES,
  getPlanByKey,
  getPlanByStripePriceId,
  TRIAL_PLAN,
  type AccessPlan,
  type BillingPlan,
  type PlanKey,
} from "@/lib/billing/plans";
import { isExpiredTrialReadOnly } from "@/lib/billing/read-only";
import { cancelsAtPeriodEnd } from "@/lib/billing/scheduled-cancellation";
import { getStripe } from "@/lib/billing/stripe";
import { getTrialDaysRemaining, getTrialPlatformUsage, isTrialActive } from "@/lib/billing/trial";
import { countAccountsByPlatform, getPlatformName } from "@/lib/config";
import { env } from "@/lib/env";
import { serverMessage, type AuthoredMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { ForbiddenError, PaymentRequiredError } from "@/lib/utils/errors";

import type { ComplimentaryAccess, FreeTrial, PrismaClient, UserSubscription } from "@prisma/client";
import type Stripe from "stripe";

type PrismaTransactionClient = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

type BillingClient = PrismaClient | PrismaTransactionClient;

/**
 * Serialize quota-sensitive writes for one user. Call this inside the same
 * database transaction as the count and write it protects.
 */
export async function lockUserForQuota(client: Prisma.TransactionClient, userId: string): Promise<void> {
  await client.$queryRaw(Prisma.sql`SELECT "id" FROM "user" WHERE "id" = ${userId} FOR UPDATE`);
}

export type SubscriptionFeature = "apiAccess" | "cliAccess";

export interface BillingUsage {
  connectedAccounts: number;
  postsThisPeriod: number;
  resetsAt?: string;
}

export interface BillingTrialStatus {
  status: "active" | "expired";
  startsAt: string;
  expiresAt: string;
  daysRemaining: number;
  postsPerPlatform: number;
  maxThreadSegments: number;
  /** Platform id → posts already charged against that platform's allowance. */
  platformUsage: Record<string, number>;
}

export interface BillingStatus {
  active: boolean;
  accessType: "stripe" | "complimentary" | "trial" | "self_hosted" | null;
  plan: AccessPlan | null;
  subscription: {
    status: string;
    planKey: string | null;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    stripePriceId: string | null;
    interval?: Interval;
    currency?: string | null;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    canceledAt: string | null;
    trialEndsAt: string | null;
  } | null;
  complimentaryAccess: {
    planKey: string;
    startsAt: string;
    expiresAt: string;
    source: string;
  } | null;
  /**
   * Present whenever the user has ever had a trial, including after it ended,
   * so the UI can tell "trial expired, upgrade" apart from "never had access".
   */
  trial: BillingTrialStatus | null;
  usage: BillingUsage;
}

export interface BillingGateContext {
  action?: string;
  platform?: string;
  connectedAccountId?: string;
  platformAccountId?: string;
  accountLabel?: string | null;
  postId?: string;
  socialAccounts?: Array<{
    connectedAccountId?: string;
    platform: string;
    platformAccountId?: string;
    accountLabel?: string | null;
  }>;
  /** Total segments in the post, root included. Only the trial caps this. */
  threadSegments?: number;
  /** Drafts do not consume the trial allowance, so they skip the volume gate. */
  isDraft?: boolean;
  /**
   * Accounts an edited post already charged for. Subtracted from the projected
   * usage so re-saving a scheduled post does not pay for it twice.
   */
  replacingSocialAccounts?: Array<{ platform: string }>;
  /**
   * True when editing a post that already exists and already counted. Skips the
   * monthly volume check on paid plans, which would otherwise block edits once
   * the user is at their limit.
   */
  isExistingPostUpdate?: boolean;
}

interface BillingEvaluation {
  status: BillingStatus;
  email: string | null;
}

/** Maps connected accounts to the `socialAccounts` shape of {@link BillingGateContext}. */
export function toBillingSocialAccounts(
  accounts: Array<{
    id: string;
    platform: string;
    platformAccountId: string;
    username?: string | null;
    displayName?: string | null;
  }>,
): NonNullable<BillingGateContext["socialAccounts"]> {
  return accounts.map((account) => ({
    connectedAccountId: account.id,
    platform: account.platform,
    platformAccountId: account.platformAccountId,
    accountLabel: account.username ?? account.displayName ?? account.platformAccountId,
  }));
}

function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;

  const separatorIndex = email.lastIndexOf("@");
  if (separatorIndex <= 0) return "***";

  const localPart = email.slice(0, separatorIndex);
  const domain = email.slice(separatorIndex + 1);
  let visibleLocalPart: string;

  if (localPart.length <= 2) {
    visibleLocalPart = `${localPart[0] ?? ""}***`;
  } else if (localPart.length <= 4) {
    visibleLocalPart = `${localPart[0]}***${localPart.at(-1)}`;
  } else {
    visibleLocalPart = `${localPart.slice(0, 2)}***${localPart.slice(-2)}`;
  }

  return `${visibleLocalPart}@${domain}`;
}

function buildBillingLogContext(
  userId: string,
  email: string | null,
  status: BillingStatus,
  context: BillingGateContext = {},
): Record<string, unknown> {
  return {
    userId,
    maskedEmail: maskEmail(email),
    action: context.action ?? "billing_gate",
    billingActive: status.active,
    accessType: status.accessType ?? "none",
    planKey: status.plan?.key ?? null,
    subscriptionStatus: status.subscription?.status ?? "none",
    subscriptionPlanKey: status.subscription?.planKey ?? null,
    subscriptionCurrentPeriodEnd: status.subscription?.currentPeriodEnd ?? null,
    complimentaryPlanKey: status.complimentaryAccess?.planKey ?? null,
    complimentaryStartsAt: status.complimentaryAccess?.startsAt ?? null,
    complimentaryExpiresAt: status.complimentaryAccess?.expiresAt ?? null,
    trialStatus: status.trial?.status ?? "none",
    trialExpiresAt: status.trial?.expiresAt ?? null,
    ...(context.platform && { platform: context.platform }),
    ...(context.connectedAccountId && { connectedAccountId: context.connectedAccountId }),
    ...(context.platformAccountId && { platformAccountId: context.platformAccountId }),
    ...(context.accountLabel && { accountLabel: context.accountLabel }),
    ...(context.postId && { postId: context.postId }),
    ...(context.socialAccounts && context.socialAccounts.length > 0 && { socialAccounts: context.socialAccounts }),
  };
}

async function resolveSocialAccountLogContext(
  userId: string,
  context: BillingGateContext,
): Promise<BillingGateContext> {
  if (!context.connectedAccountId || (context.platform && context.platformAccountId)) {
    return context;
  }

  const account = await prisma.connectedAccount.findFirst({
    where: { id: context.connectedAccountId, userId },
    select: {
      platform: true,
      platformAccountId: true,
      username: true,
      displayName: true,
    },
  });
  if (!account) return context;

  return {
    ...context,
    platform: context.platform ?? account.platform,
    platformAccountId: context.platformAccountId ?? account.platformAccountId,
    accountLabel: context.accountLabel ?? account.username ?? account.displayName ?? account.platformAccountId,
  };
}

function toDate(timestamp: number | null | undefined): Date | null {
  return timestamp ? new Date(timestamp * 1000) : null;
}

function toISOString(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function getStripeObjectId(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

function getSubscriptionItem(subscription: Stripe.Subscription): Stripe.SubscriptionItem | null {
  return subscription.items.data[0] ?? null;
}

function getSubscriptionPrice(subscription: Stripe.Subscription): {
  priceId: string | null;
  productId: string | null;
} {
  const price = getSubscriptionItem(subscription)?.price;
  if (!price) {
    return { priceId: null, productId: null };
  }

  const product = price.product;
  const productId = typeof product === "string" ? product : product && "id" in product ? product.id : null;

  return {
    priceId: price.id,
    productId,
  };
}

function getSubscriptionPeriod(subscription: Stripe.Subscription): {
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
} {
  const item = getSubscriptionItem(subscription);
  return {
    currentPeriodStart: toDate(item?.current_period_start),
    currentPeriodEnd: toDate(item?.current_period_end),
  };
}

function resolvePlanForSubscription(
  subscription: Pick<UserSubscription, "planKey" | "stripePriceId"> | null,
): BillingPlan | null {
  if (!subscription) return null;
  return getPlanByStripePriceId(subscription.stripePriceId) ?? getPlanByKey(subscription.planKey);
}

function resolvePlanForComplimentaryAccess(access: Pick<ComplimentaryAccess, "planKey"> | null): BillingPlan | null {
  if (!access) return null;
  return getPlanByKey(access.planKey);
}

function isSubscriptionRecordActive(
  subscription: Pick<UserSubscription, "status" | "currentPeriodEnd"> | null,
): boolean {
  if (!subscription) return false;
  if (!ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) return false;
  return !subscription.currentPeriodEnd || subscription.currentPeriodEnd.getTime() >= Date.now();
}

function isComplimentaryAccessActive(
  access: Pick<ComplimentaryAccess, "startsAt" | "expiresAt"> | null,
  now: Date,
): boolean {
  if (!access) return false;
  return access.startsAt.getTime() <= now.getTime() && access.expiresAt.getTime() > now.getTime();
}

function buildTrialStatus(
  trial: FreeTrial,
  platformUsage: Record<string, number>,
  now: Date,
): BillingTrialStatus | null {
  const { postsPerPlatform, maxThreadSegments } = TRIAL_PLAN.limits;
  if (postsPerPlatform === null || maxThreadSegments === null) return null;

  return {
    status: isTrialActive(trial, now) ? "active" : "expired",
    startsAt: trial.startsAt.toISOString(),
    expiresAt: trial.expiresAt.toISOString(),
    daysRemaining: getTrialDaysRemaining(trial, now),
    postsPerPlatform: postsPerPlatform + (trial.bonusPostsPerPlatform ?? 0),
    maxThreadSegments,
    platformUsage,
  };
}

function getComplimentaryUsagePeriod(access: ComplimentaryAccess, now: Date): { start: Date; end: Date } {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

  return {
    start: access.startsAt.getTime() > monthStart.getTime() ? access.startsAt : monthStart,
    end: access.expiresAt.getTime() < nextMonthStart.getTime() ? access.expiresAt : nextMonthStart,
  };
}

async function findUserIdForStripeSubscription(subscription: Stripe.Subscription, fallbackUserId?: string | null) {
  const customerId = getStripeObjectId(subscription.customer);
  if (!customerId) return fallbackUserId ?? null;

  const metadataUserId = subscription.metadata.userId;
  if (metadataUserId) return metadataUserId;
  if (fallbackUserId) return fallbackUserId;

  const existingSubscription = await prisma.userSubscription.findFirst({
    where: {
      OR: [{ stripeSubscriptionId: subscription.id }, { stripeCustomerId: customerId }],
    },
    select: { userId: true },
  });
  if (existingSubscription) return existingSubscription.userId;

  const user = await prisma.user.findFirst({
    where: { stripeCustomerId: customerId },
    select: { id: true },
  });

  return user?.id ?? null;
}

async function persistStripeSubscription(subscription: Stripe.Subscription, fallbackUserId?: string | null) {
  const userId = await findUserIdForStripeSubscription(subscription, fallbackUserId);
  const customerId = getStripeObjectId(subscription.customer);

  if (!userId || !customerId) {
    return null;
  }

  return prisma.$transaction(
    async (client) => {
      // Lock before reading Stripe, not only before writing: concurrent webhook
      // handlers must not commit customer snapshots fetched in the opposite order.
      await lockUserForQuota(client, userId);
      let selected: Stripe.Subscription | null = null;
      const now = Date.now();
      const priority = (candidate: Stripe.Subscription) => {
        const { priceId } = getSubscriptionPrice(candidate);
        const plan = getPlanByStripePriceId(priceId) ?? getPlanByKey(candidate.metadata.planKey);
        const { currentPeriodEnd } = getSubscriptionPeriod(candidate);
        if (!plan || (currentPeriodEnd && currentPeriodEnd.getTime() < now)) return 0;
        return candidate.status === "active" ? 2 : candidate.status === "trialing" ? 1 : 0;
      };

      // An invoice retry for an older subscription must not revoke access from
      // another paid subscription. Include canceled subscriptions and every page
      // so cancellation and delayed events reconcile the same customer state.
      for await (const candidate of getStripe().subscriptions.list({
        customer: customerId,
        status: "all",
        limit: 100,
      })) {
        if (candidate.metadata.userId && candidate.metadata.userId !== userId) continue;
        if (
          !selected ||
          priority(candidate) > priority(selected) ||
          (priority(candidate) === priority(selected) &&
            (candidate.created > selected.created ||
              (candidate.created === selected.created && candidate.id > selected.id)))
        ) {
          selected = candidate;
        }
      }
      if (!selected) throw new Error("No Stripe subscription found for this account");

      const { priceId, productId } = getSubscriptionPrice(selected);
      const plan = getPlanByStripePriceId(priceId) ?? getPlanByKey(selected.metadata.planKey);
      const { currentPeriodStart, currentPeriodEnd } = getSubscriptionPeriod(selected);
      const data = {
        stripeCustomerId: customerId,
        stripeSubscriptionId: selected.id,
        stripePriceId: priceId,
        billingInterval:
          getSubscriptionItem(selected)?.price?.recurring?.interval === "year"
            ? "yearly"
            : (resolvePrice(priceId)?.interval ?? "monthly"),
        billingCurrency: selected.currency,
        stripeProductId: productId,
        planKey: plan?.key ?? selected.metadata.planKey ?? null,
        status: selected.status,
        currentPeriodStart,
        currentPeriodEnd,
        cancelAtPeriodEnd: cancelsAtPeriodEnd(selected),
        canceledAt: toDate(selected.canceled_at),
        trialEndsAt: toDate(selected.trial_end),
      };
      const syncedSubscription = await client.userSubscription.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      });
      await client.user.update({ where: { id: userId }, data: { stripeCustomerId: customerId } });
      return syncedSubscription;
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}

export async function syncStripeSubscriptionById(subscriptionId: string, fallbackUserId?: string | null) {
  const subscription = await getStripe().subscriptions.retrieve(subscriptionId, {
    expand: ["items.data.price.product"],
  });
  return persistStripeSubscription(subscription, fallbackUserId);
}

/**
 * Treat webhook objects as notifications. Reconcile canonical customer state,
 * including other subscriptions, rather than persisting the event payload.
 */
export async function syncStripeSubscription(subscription: Stripe.Subscription, fallbackUserId?: string | null) {
  return syncStripeSubscriptionById(subscription.id, fallbackUserId);
}

export async function syncStripeInvoiceSubscription(invoice: Stripe.Invoice) {
  const subscriptionDetails =
    invoice.parent?.type === "subscription_details" ? invoice.parent.subscription_details : null;
  const subscriptionId = getStripeObjectId(subscriptionDetails?.subscription);
  if (!subscriptionId) return null;

  return syncStripeSubscriptionById(subscriptionId, subscriptionDetails?.metadata?.userId);
}

export async function syncCheckoutSession(session: Stripe.Checkout.Session) {
  const userId = session.metadata?.userId || session.client_reference_id || null;
  const customerId = getStripeObjectId(session.customer);

  if (userId && customerId) {
    await prisma.user.update({
      where: { id: userId },
      data: { stripeCustomerId: customerId },
    });
  }

  const subscriptionId = getStripeObjectId(session.subscription);
  if (!subscriptionId) {
    return null;
  }

  return syncStripeSubscriptionById(subscriptionId, userId);
}

async function getBillingEvaluation(userId: string, client: BillingClient = prisma): Promise<BillingEvaluation> {
  if (env.SELF_HOSTED) {
    const connectedAccounts = await client.connectedAccount.count({ where: { userId } });
    return {
      email: null,
      status: {
        active: true,
        accessType: "self_hosted",
        plan: null,
        subscription: null,
        complimentaryAccess: null,
        trial: null,
        usage: {
          connectedAccounts,
          postsThisPeriod: 0,
        },
      },
    };
  }

  const user = await client.user.findUnique({
    where: { id: userId },
    select: {
      email: true,
      subscription: true,
      complimentaryAccess: true,
      freeTrial: true,
    },
  });

  const subscription = user?.subscription ?? null;
  const complimentaryAccess = user?.complimentaryAccess ?? null;
  const freeTrial = user?.freeTrial ?? null;
  const subscribedPlan = resolvePlanForSubscription(subscription);
  const subscriptionPlan =
    subscribedPlan && subscribedPlan.limits.postsPerMonth !== null && subscription?.postsPerMonthOverride != null
      ? {
          ...subscribedPlan,
          limits: {
            ...subscribedPlan.limits,
            postsPerMonth: Math.max(subscribedPlan.limits.postsPerMonth, subscription.postsPerMonthOverride),
          },
        }
      : subscribedPlan;
  const complimentaryPlan = resolvePlanForComplimentaryAccess(complimentaryAccess);
  const now = new Date();
  const stripeActive = isSubscriptionRecordActive(subscription) && subscriptionPlan !== null;
  const complimentaryActive = isComplimentaryAccessActive(complimentaryAccess, now) && complimentaryPlan !== null;
  // Paid access always wins: a user who subscribes mid-trial gets their plan's
  // limits immediately rather than staying capped at the trial allowance.
  const trialActive = !stripeActive && !complimentaryActive && isTrialActive(freeTrial, now);
  const accessType = stripeActive ? "stripe" : complimentaryActive ? "complimentary" : trialActive ? "trial" : null;
  const active = accessType !== null;
  const plan = stripeActive
    ? subscriptionPlan
    : complimentaryActive
      ? complimentaryPlan
      : trialActive
        ? {
            ...TRIAL_PLAN,
            limits: {
              ...TRIAL_PLAN.limits,
              postsPerPlatform: (TRIAL_PLAN.limits.postsPerPlatform ?? 0) + (freeTrial?.bonusPostsPerPlatform ?? 0),
            },
          }
        : null;
  const complimentaryPeriod = complimentaryActive
    ? getComplimentaryUsagePeriod(complimentaryAccess as ComplimentaryAccess, now)
    : null;
  const interval =
    subscription?.billingInterval === "yearly"
      ? "yearly"
      : (resolvePrice(subscription?.stripePriceId)?.interval ?? "monthly");
  const window =
    stripeActive && interval === "yearly" && subscription?.currentPeriodStart && subscription.currentPeriodEnd
      ? monthlyWindow(subscription.currentPeriodStart, subscription.currentPeriodEnd, now)
      : null;
  const start = stripeActive
    ? (window?.start ?? subscription?.currentPeriodStart ?? new Date(0))
    : trialActive && freeTrial
      ? freeTrial.startsAt
      : (complimentaryPeriod?.start ?? new Date(0));
  const end = stripeActive ? (window?.end ?? subscription?.currentPeriodEnd ?? undefined) : complimentaryPeriod?.end;
  const postWhere = {
    importedNativeAccountId: null,
    userId,
    createdAt: {
      gte: start,
      ...(end ? { lt: end } : {}),
    },
  };

  const [connectedAccounts, postsThisPeriod, trialPlatformUsage] = await Promise.all([
    client.connectedAccount.count({ where: { userId } }),
    active ? client.post.count({ where: postWhere }) : Promise.resolve(0),
    // Only the trial charges per platform, so nobody else pays for this query.
    freeTrial && !stripeActive && !complimentaryActive
      ? getTrialPlatformUsage(userId, freeTrial, client)
      : Promise.resolve({}),
  ]);

  return {
    email: user?.email ?? null,
    status: {
      active,
      accessType,
      plan,
      subscription: subscription
        ? {
            status: subscription.status,
            planKey: subscribedPlan?.key ?? subscription.planKey,
            stripeCustomerId: subscription.stripeCustomerId,
            stripeSubscriptionId: subscription.stripeSubscriptionId,
            stripePriceId: subscription.stripePriceId,
            interval,
            currency: subscription.billingCurrency,
            currentPeriodStart: toISOString(subscription.currentPeriodStart),
            currentPeriodEnd: toISOString(subscription.currentPeriodEnd),
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            canceledAt: toISOString(subscription.canceledAt),
            trialEndsAt: toISOString(subscription.trialEndsAt),
          }
        : null,
      complimentaryAccess: complimentaryAccess
        ? {
            planKey: complimentaryAccess.planKey,
            startsAt: complimentaryAccess.startsAt.toISOString(),
            expiresAt: complimentaryAccess.expiresAt.toISOString(),
            source: complimentaryAccess.source,
          }
        : null,
      trial: freeTrial ? buildTrialStatus(freeTrial, trialPlatformUsage, now) : null,
      usage: {
        connectedAccounts,
        postsThisPeriod,
        resetsAt: end?.toISOString(),
      },
    },
  };
}

/** Resolve the effective paid tier without counting posts or loading trial usage. */
export async function getActivePaidPlanKey(userId: string, client: BillingClient = prisma): Promise<PlanKey | null> {
  if (env.SELF_HOSTED) return "pro";
  const user = await client.user.findUnique({
    where: { id: userId },
    select: {
      subscription: { select: { planKey: true, stripePriceId: true, status: true, currentPeriodEnd: true } },
      complimentaryAccess: { select: { planKey: true, startsAt: true, expiresAt: true } },
    },
  });
  const subscription = user?.subscription ?? null;
  if (isSubscriptionRecordActive(subscription)) {
    const plan = resolvePlanForSubscription(subscription);
    if (plan) return plan.key;
  }
  const access = user?.complimentaryAccess ?? null;
  return isComplimentaryAccessActive(access, new Date())
    ? (resolvePlanForComplimentaryAccess(access)?.key ?? null)
    : null;
}

export async function getBillingStatus(userId: string, client: BillingClient = prisma): Promise<BillingStatus> {
  const evaluation = await getBillingEvaluation(userId, client);
  return evaluation.status;
}

export async function getBillingErrorLogContext(
  userId: string,
  context: BillingGateContext = {},
): Promise<Record<string, unknown>> {
  const { status, email } = await getBillingEvaluation(userId);
  return buildBillingLogContext(userId, email, status, context);
}

async function assertActiveBillingEvaluation(
  userId: string,
  context: BillingGateContext = {},
  allowExpiredTrialRead = false,
): Promise<BillingEvaluation> {
  const evaluation = await getBillingEvaluation(userId);
  const { status, email } = evaluation;

  if (env.SELF_HOSTED) {
    return evaluation;
  }

  if (allowExpiredTrialRead && isExpiredTrialReadOnly(status)) return evaluation;

  if (!status.active || !status.plan) {
    const resolvedContext = await resolveSocialAccountLogContext(userId, context);
    await recordFunnelEvent(userId, "billing_denied", {
      key: `${userId}:${context.action ?? "billing_gate"}:${new Date().toISOString().slice(0, 10)}`,
      properties: {
        reason: status.trial?.status === "expired" ? "trial_expired" : "no_access",
        method: context.action ?? "billing_gate",
      },
    });
    throw new PaymentRequiredError(
      paymentRequiredMessage(status, "to keep using SimplePost"),
      buildBillingLogContext(userId, email, status, resolvedContext),
    );
  }

  return evaluation;
}

export async function assertActiveSubscription(
  userId: string,
  context: BillingGateContext = {},
  options: { allowExpiredTrialRead?: boolean } = {},
): Promise<BillingStatus> {
  const evaluation = await assertActiveBillingEvaluation(userId, context, options.allowExpiredTrialRead);
  return evaluation.status;
}

export async function assertPlanFeature(
  userId: string,
  feature: SubscriptionFeature,
  context: BillingGateContext = {},
  options: { allowExpiredTrialRead?: boolean } = {},
): Promise<void> {
  if (env.SELF_HOSTED) {
    return;
  }

  const gateContext = { ...context, action: context.action ?? `use_${feature}` };
  const { status, email } = await assertActiveBillingEvaluation(userId, gateContext, options.allowExpiredTrialRead);
  if (options.allowExpiredTrialRead && isExpiredTrialReadOnly(status)) return;

  if (!status.plan?.limits[feature]) {
    const featureMessage =
      feature === "apiAccess"
        ? status.plan?.name
          ? serverMessage("API access is not included in your {{plan}} plan", { plan: status.plan.name })
          : serverMessage("API access is not included in your current plan")
        : status.plan?.name
          ? serverMessage("CLI access is not included in your {{plan}} plan", { plan: status.plan.name })
          : serverMessage("CLI access is not included in your current plan");
    const resolvedContext = await resolveSocialAccountLogContext(userId, gateContext);
    throw new ForbiddenError(featureMessage, buildBillingLogContext(userId, email, status, resolvedContext));
  }
}

/**
 * A user who has had a trial needs different wording from one who never had
 * access at all: "your trial ended" explains why something that worked
 * yesterday stopped working today.
 */
function paymentRequiredMessage(
  status: BillingStatus,
  purpose: "to keep using SimplePost" | "to keep scheduling with SimplePost",
): AuthoredMessage {
  if (status.subscription) {
    if (["past_due", "unpaid", "incomplete"].includes(status.subscription.status)) {
      return serverMessage("Your subscription payment needs attention. Open Billing to update your payment details.");
    }
    return purpose === "to keep using SimplePost"
      ? serverMessage("Your SimplePost subscription is not active. Choose a plan to keep using SimplePost.")
      : serverMessage("Your SimplePost subscription is not active. Choose a plan to keep scheduling with SimplePost.");
  }
  if (status.trial)
    return purpose === "to keep using SimplePost"
      ? serverMessage("Your free trial has ended. Choose a plan to keep using SimplePost.")
      : serverMessage("Your free trial has ended. Choose a plan to keep scheduling with SimplePost.");
  return serverMessage("An active SimplePost subscription is required");
}

/**
 * Trial volume gate: an allowance per platform rather than a monthly total, so
 * a user can try every platform without one busy channel eating the whole quota.
 * Throws nothing when the caller is not on the trial plan.
 *
 * The check is a projection rather than a simple "already at the cap" test, so
 * a post that would push a platform past its allowance is rejected up front
 * instead of landing and putting the account over. `replacingSocialAccounts`
 * carries what an edited post already charged, so re-saving it is free and only
 * newly added accounts cost anything.
 */
function assertTrialAllowance(
  userId: string,
  email: string | null,
  status: BillingStatus,
  context: BillingGateContext,
): void {
  const { postsPerPlatform, maxThreadSegments } = status.plan?.limits ?? {};
  if (status.accessType !== "trial" || !status.trial) return;
  // Drafts are free. Only scheduling or publishing charges the allowance.
  if (context.isDraft) return;

  if (maxThreadSegments != null && (context.threadSegments ?? 1) > maxThreadSegments) {
    throw new ForbiddenError(
      serverMessage(
        "The free trial allows up to {{maxThreadSegments}} posts in a thread. Upgrade to publish longer threads.",
        { maxThreadSegments: String(maxThreadSegments) },
      ),
      buildBillingLogContext(userId, email, status, context),
      "TRIAL_ALLOWANCE",
    );
  }

  if (postsPerPlatform == null) return;

  const requested = countAccountsByPlatform(context.socialAccounts);
  const replacing = countAccountsByPlatform(context.replacingSocialAccounts);
  const exceeded = Object.entries(requested)
    .filter(([platform, count]) => {
      const used = status.trial?.platformUsage[platform] ?? 0;
      return used - (replacing[platform] ?? 0) + count > postsPerPlatform;
    })
    .map(([platform]) => getPlatformName(platform));

  if (exceeded.length > 0) {
    throw new ForbiddenError(
      serverMessage(
        "The free trial includes {{postsPerPlatform}} posts per platform, and {{value2}} would go over. Choose a plan to keep posting.",
        { postsPerPlatform: String(postsPerPlatform), value2: String(exceeded.join(", ")) },
      ),
      buildBillingLogContext(userId, email, status, context),
      "TRIAL_ALLOWANCE",
    );
  }
}

/**
 * Gate for anything that puts a post in front of a platform: creating one, or
 * editing an existing one. Both paths run through here so the trial allowance
 * cannot be sidestepped by saving a draft and scheduling it afterwards.
 */
export async function assertCanCreatePost(
  userId: string,
  client: BillingClient = prisma,
  context: BillingGateContext = {},
): Promise<void> {
  if (env.SELF_HOSTED) {
    return;
  }

  const gateContext = { ...context, action: context.action ?? "create_post" };
  const { status, email } = await getBillingEvaluation(userId, client);
  if (!status.active || !status.plan) {
    throw new PaymentRequiredError(
      paymentRequiredMessage(status, "to keep scheduling with SimplePost"),
      buildBillingLogContext(userId, email, status, gateContext),
      !status.subscription && status.trial ? "TRIAL_EXPIRED" : undefined,
    );
  }

  assertTrialAllowance(userId, email, status, gateContext);

  // An edit re-saves a post that already counted against the monthly total;
  // charging it again would block editing as soon as the user hits their limit.
  if (gateContext.isExistingPostUpdate) {
    return;
  }

  const limit = status.plan?.limits.postsPerMonth;

  if (limit && status.usage.postsThisPeriod >= limit) {
    void recordFunnelEvent(userId, "quota_denied", {
      planAtTime: true,
      properties: { resource: "posts", limit, used: status.usage.postsThisPeriod },
    });
    throw new ForbiddenError(
      status.plan?.name
        ? serverMessage("Your {{plan}} plan includes {{count, number}} posts per month", {
            plan: status.plan.name,
            count: limit,
          })
        : serverMessage("Your current plan includes {{count, number}} posts per month", { count: limit }),
      buildBillingLogContext(userId, email, status, gateContext),
    );
  }
}

export async function assertCanConnectAccount(
  params: {
    userId: string;
    workspaceId?: string | null;
    platform: string;
    platformAccountId: string;
    accountLabel?: string | null;
  },
  client: BillingClient = prisma,
): Promise<void> {
  if (env.SELF_HOSTED) {
    return;
  }

  const existingAccount = await client.connectedAccount.findFirst({
    where: {
      userId: params.userId,
      workspaceId: params.workspaceId ?? null,
      platform: params.platform,
      platformAccountId: params.platformAccountId,
    },
    select: { id: true },
  });

  if (existingAccount) {
    return;
  }

  const { status, email } = await getBillingEvaluation(params.userId, client);
  const logContext = buildBillingLogContext(params.userId, email, status, {
    action: "connect_social_account",
    platform: params.platform,
    platformAccountId: params.platformAccountId,
    accountLabel: params.accountLabel,
  });
  if (!status.active || !status.plan) {
    throw new PaymentRequiredError(
      status.trial
        ? serverMessage("Your free trial has ended. Choose a plan to connect more accounts.")
        : serverMessage("An active SimplePost subscription is required to connect accounts"),
      logContext,
    );
  }

  const accountLimit = status.plan.limits.socialAccounts;
  if (accountLimit !== null && status.usage.connectedAccounts + 1 > accountLimit) {
    void recordFunnelEvent(params.userId, "quota_denied", {
      planAtTime: true,
      properties: { resource: "accounts", limit: accountLimit, used: status.usage.connectedAccounts },
    });
    throw new ForbiddenError(
      serverMessage("Your {{plan}} plan includes {{count, number}} social accounts", {
        plan: status.plan.name,
        count: accountLimit,
      }),
      logContext,
    );
  }
}
