import { type NextRequest, NextResponse } from "next/server";

import { allowsNewInstagramFacebookConnections } from "@/lib/accounts/instagram-facebook-config";
import { pricingEnabled } from "@/lib/billing/plans";
import { appSettings } from "@/lib/config/runtime";
import { getUserFeatures, hasFeature } from "@/lib/features";
import { mediaPilot } from "@/lib/media-library/pilot";
import { requireBrowserSession, requireReadAuth } from "@/lib/middleware/auth";
import { pilot } from "@/lib/partner/protocol";
import { handleApiError, PaymentRequiredError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

async function featuresForRequest(req: NextRequest) {
  try {
    const session = await requireReadAuth(req);
    const grants = await getUserFeatures(session.user.id);
    const features = grants.filter(
      (f) =>
        f !== "MEDIA" ||
        ((appSettings.POST_MEDIA_SECRET?.length ?? 0) >= 32 &&
          mediaPilot({
            email: session.user.email,
            emailVerified: "emailVerified" in session.user && session.user.emailVerified === true,
          })),
    );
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
    if (pricingEnabled()) {
      const features = await getUserFeatures(session.user.id);
      return features.filter(
        (f) => f !== "MEDIA" || ((appSettings.POST_MEDIA_SECRET?.length ?? 0) >= 32 && mediaPilot(session.user)),
      );
    }
    if (await hasFeature(session.user.id, "TEAM_WORKSPACES"))
      return (await hasFeature(session.user.id, "BIGBANG"))
        ? [
            "TEAM_WORKSPACES",
            "BIGBANG",
            ...((await hasFeature(session.user.id, "INSTAGRAM_ADVANCED")) ? ["INSTAGRAM_ADVANCED"] : []),
          ]
        : ["TEAM_WORKSPACES"];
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
