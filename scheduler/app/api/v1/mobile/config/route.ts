import { hostedConfig } from "../../../../../hosted-config/runtime";
import { nativeAppleSignInEnabled } from "@/lib/auth/native-apple";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { SOCIAL_PLATFORMS } from "@/lib/config";
import { getPlatformOAuthConfig } from "@/lib/oauth/config";

export const dynamic = "force-dynamic";

/** The native client uses the same deployment-specific sign-in and connection choices as the website. */
export function GET() {
  return Response.json({
    plans: BILLING_PLANS.map(({ key, name, description, prices, features }) => ({
      key,
      name,
      description,
      prices,
      features,
    })),
    googleSignIn: Boolean(hostedConfig.GOOGLE_CLIENT_ID && hostedConfig.GOOGLE_CLIENT_SECRET),
    appleSignIn: nativeAppleSignInEnabled(),
    platforms: SOCIAL_PLATFORMS.filter(
      (platform) => platform.connectionType === "manual" || getPlatformOAuthConfig(platform.id)?.clientId,
    ).map(({ id, name, connectionType }) => ({ id, name, connectionType })),
  });
}
