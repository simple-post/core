import { nativeAppleSignInEnabled } from "@/lib/auth/native-apple";
import { pricingEnabled, getBillingPlanPrice, BILLING_PLANS } from "@/lib/billing/plans";
import { SOCIAL_PLATFORMS } from "@/lib/config";
import { appSettings } from "@/lib/config/runtime";
import { getPlatformOAuthConfig } from "@/lib/oauth/config";

export const dynamic = "force-dynamic";

/** The native client uses the same deployment-specific sign-in and connection choices as the website. */
export function GET() {
  return Response.json({
    plans: BILLING_PLANS.map((plan) => ({
      ...(pricingEnabled()
        ? {
            yearly: {
              usd: getBillingPlanPrice(plan, "usd", "yearly"),
              eur: getBillingPlanPrice(plan, "eur", "yearly"),
            },
          }
        : {}),
      key: plan.key,
      name: plan.name,
      description: plan.description,
      prices: plan.prices,
      features: plan.features,
    })),
    googleSignIn: Boolean(appSettings.GOOGLE_CLIENT_ID && appSettings.GOOGLE_CLIENT_SECRET),
    appleSignIn: nativeAppleSignInEnabled(),
    platforms: SOCIAL_PLATFORMS.filter(
      (platform) => platform.connectionType === "manual" || getPlatformOAuthConfig(platform.id)?.clientId,
    ).map(({ id, name, connectionType }) => ({ id, name, connectionType })),
  });
}
