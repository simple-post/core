import { type NextRequest, NextResponse } from "next/server";

import { allowsNewInstagramFacebookConnections } from "@/lib/accounts/instagram-facebook-config";
import { pricingEnabled } from "@/lib/billing/plans";
import { hasFeature } from "@/lib/features";
import { requireBrowserSession, requireReadAuth } from "@/lib/middleware/auth";
import { pilot } from "@/lib/partner/protocol";
import { getUiFeatures } from "@/lib/ui-features";
import { handleApiError, PaymentRequiredError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

async function featuresForRequest(req: NextRequest) {
  try {
    const session = await requireReadAuth(req);
    const features = await getUiFeatures(session.user);
    if (
      !req.headers.has("authorization") &&
      "emailVerified" in session.user &&
      pilot({ email: session.user.email, emailVerified: session.user.emailVerified === true })
    )
      return [...features, "PARTNER_CONNECTION"];
    return features;
  } catch (error) {
    if (!(error instanceof PaymentRequiredError) || req.headers.has("authorization")) throw error;
    // Planning is available to the private pilot even without personal publishing access.
    const session = await requireBrowserSession(req);
    if (pricingEnabled()) return getUiFeatures(session.user);
    if (await hasFeature(session.user.id, "TEAM_WORKSPACES")) {
      const bigbang = await hasFeature(session.user.id, "BIGBANG");
      return [
        "TEAM_WORKSPACES",
        ...(bigbang ? ["BIGBANG"] : []),
        ...((await hasFeature(session.user.id, "ENGAGEMENT_ADVANCED")) ? ["ENGAGEMENT_ADVANCED"] : []),
        ...(bigbang && (await hasFeature(session.user.id, "INSTAGRAM_ADVANCED")) ? ["INSTAGRAM_ADVANCED"] : []),
      ];
    }
    throw error;
  }
}

export async function GET(req: NextRequest) {
  try {
    const features = await featuresForRequest(req);
    const instagramFacebookLogin = !req.headers.has("authorization") && allowsNewInstagramFacebookConnections();
    return NextResponse.json(
      { features: instagramFacebookLogin ? [...features, "INSTAGRAM_FACEBOOK_LOGIN"] : features },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
