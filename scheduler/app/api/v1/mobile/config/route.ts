import { SOCIAL_PLATFORMS } from "@/lib/config";
import { getPlatformOAuthConfig } from "@/lib/oauth/config";

export const dynamic = "force-dynamic";

/** The native client uses the same deployment-specific sign-in and connection choices as the website. */
export function GET() {
  return Response.json({
    googleSignIn: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    platforms: SOCIAL_PLATFORMS.filter(
      (platform) => platform.connectionType === "manual" || getPlatformOAuthConfig(platform.id)?.clientId,
    ).map(({ id, name, connectionType }) => ({ id, name, connectionType })),
  });
}
