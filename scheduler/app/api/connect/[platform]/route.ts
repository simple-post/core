import { type NextRequest, NextResponse } from "next/server";

import { handoffSource } from "@/lib/accounts/assistant-handoff";
import { INSTAGRAM_FACEBOOK_SCOPES, usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { allowsNewInstagramFacebookConnections } from "@/lib/accounts/instagram-facebook-config";
import { PILOT_CONNECTION_FEATURES } from "@/lib/accounts/reconnect-navigation";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { engagedInboxPlatforms, engagementPlatforms } from "@/lib/engagement";
import { env } from "@/lib/env";
import { hasPlatformFeature } from "@/lib/feature-platforms";
import { getUserFeatures, requireInstagramAdvanced } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { authLogger } from "@/lib/logger";
import { requireAuth, requireBrowserSession } from "@/lib/middleware/auth";
import {
  getPlatformOAuthConfig,
  createOAuthState,
  generatePkce,
  getErrorRedirectUrl,
  setPkceCookie,
} from "@/lib/oauth";
import { pushBlueskyAuthorization } from "@/lib/oauth/bluesky-authorization";
import { getBlueskyRedirectUri } from "@/lib/oauth/bluesky-client";
import { withAnalyticsScopes } from "@/lib/post-analytics/permissions";
import { prisma } from "@/lib/prisma";
import { decryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { enabledInboxScopes } from "@/lib/social/permissions";
import { handleApiError, BadRequestError, ForbiddenError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export async function GET(request: NextRequest, { params }: { params: Promise<{ platform: string }> }) {
  let source: "assistant_handoff" | undefined;
  let measurementUserId: string | null = null;
  let measurementPlatform = "unknown";
  try {
    const { platform } = await params;
    measurementPlatform = platform;
    const session =
      request.nextUrl.searchParams.get("workspace") && !request.headers.has("authorization")
        ? await requireBrowserSession(request)
        : await requireAuth(request, { action: "connect_social_account", platform });
    measurementUserId = session.user.id;
    source = handoffSource(request.nextUrl.searchParams.get("handoffToken"), session.user.id, platform);
    await recordFunnelEvent(measurementUserId, "social_connection_started", { properties: { platform, source } });

    if (!isSocialPlatformEnabled(platform)) {
      throw new BadRequestError(serverMessage("Social platform is not enabled in this environment"));
    }

    const requestedFacebookLogin = request.nextUrl.searchParams.get("method") === "facebook";
    if (requestedFacebookLogin && platform !== "instagram")
      throw new BadRequestError("Instagram with Facebook Login is disabled.");

    const requestedReconnectId =
      (platform === "instagram" ? request.nextUrl.searchParams.get("inboxAccountId") : null) ??
      request.nextUrl.searchParams.get("reconnectAccountId");

    const baseURL = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
    const { workspaceId, userId } = await workspaceConnections(
      session.user.id,
      request.nextUrl.searchParams.get("workspace"),
      "connect",
    );
    const engaged = await engagementPlatforms(userId, session.user.id);
    const config = getPlatformOAuthConfig(platform, engaged.includes(platform));
    const inboxAccountId = request.nextUrl.searchParams.get("inboxAccountId");
    const nativeAccount =
      platform === "linkedin" && (inboxAccountId || requestedReconnectId)
        ? await prisma.connectedAccount.findFirst({
            where: { userId, workspaceId, platform, id: inboxAccountId || requestedReconnectId! },
            select: { platformAccountId: true },
          })
        : undefined;
    const inboxScopes = enabledInboxScopes(
      platform,
      nativeAccount?.platformAccountId,
      await engagedInboxPlatforms(userId, session.user.id),
    );
    if (
      inboxAccountId &&
      (!(await hasPlatformFeature(session.user.id, "SOCIAL_INBOX", platform)) ||
        (userId !== session.user.id && !(await hasPlatformFeature(userId, "SOCIAL_INBOX", platform))))
    )
      throw new ForbiddenError("Inbox permissions are unavailable for this connection.");
    const instagramReconnect =
      platform === "instagram" && requestedReconnectId
        ? await prisma.connectedAccount.findFirst({
            where: { id: requestedReconnectId, userId, workspaceId, platform },
            select: { id: true, tokenMetadata: true },
          })
        : null;
    if (inboxAccountId) {
      const account =
        platform === "instagram"
          ? instagramReconnect
          : await prisma.connectedAccount.findFirst({
              where: { id: inboxAccountId, userId, workspaceId, platform },
              select: { id: true },
            });
      if (!account || inboxScopes.length === 0)
        throw new BadRequestError("Inbox permissions are unavailable for this connection.");
    }
    const alreadyUsesFacebook = usesInstagramFacebookLogin(
      decryptTokenMetadata(instagramReconnect?.tokenMetadata ?? null),
    );

    if (requestedFacebookLogin || alreadyUsesFacebook) {
      const engagement = engaged.includes("instagram");
      if (inboxAccountId && alreadyUsesFacebook && !engagement)
        throw new BadRequestError("Inbox permissions are unavailable for Instagram with Facebook Login.");
      if (
        (!allowsNewInstagramFacebookConnections() && !alreadyUsesFacebook) ||
        (inboxAccountId && !alreadyUsesFacebook)
      )
        throw new BadRequestError("This authorization is unavailable for Instagram with Facebook Login.");
      if (requestedReconnectId && !instagramReconnect)
        throw new BadRequestError("The connection to reconnect is unavailable.");
      const facebook = getPlatformOAuthConfig("facebook");
      if (!facebook?.clientId || !facebook.clientSecret) throw new BadRequestError("Facebook Login is not configured.");

      const eligible = async (feature: "POST_ANALYTICS" | "SOCIAL_INBOX") =>
        (await hasPlatformFeature(session.user.id, feature, "instagram")) &&
        (session.user.id === userId || (await hasPlatformFeature(userId, feature, "instagram")));
      const insights =
        engagement &&
        withAnalyticsScopes("instagram", "").includes("instagram_business_manage_insights") &&
        (await eligible("POST_ANALYTICS"));
      const comments =
        engagement && inboxScopes.includes("instagram_business_manage_comments") && (await eligible("SOCIAL_INBOX"));
      const shopping = alreadyUsesFacebook && request.nextUrl.searchParams.get("shopping") === "1";
      if (shopping) {
        await requireInstagramAdvanced(session.user.id);
        if (userId !== session.user.id) await requireInstagramAdvanced(userId);
      }
      const inventory = shopping && request.nextUrl.searchParams.get("inventory") === "1";
      if (inventory && userId !== session.user.id) throw new ForbiddenError();
      const state = createOAuthState(session.user.id, "facebook", source, undefined, undefined, {
        workspaceId: workspaceId ?? undefined,
        reconnectAccountId: instagramReconnect?.id,
        instagramViaFacebook: true,
        ...(inventory && { instagramInventory: true }),
      });
      const authorization = new URL(facebook.authUrl);
      authorization.search = new URLSearchParams({
        client_id: facebook.clientId,
        redirect_uri: `${baseURL}/api/connect/callback/facebook`,
        response_type: "code",
        scope: [
          ...INSTAGRAM_FACEBOOK_SCOPES,
          ...(insights ? ["instagram_manage_insights"] : []),
          ...(comments ? ["instagram_manage_comments"] : []),
          ...(comments && inboxScopes.includes("instagram_business_manage_messages")
            ? ["instagram_manage_messages", "pages_manage_metadata"]
            : []),
          // Inventory is a separate, explicit opt-in on a shopping reconnect.
          ...(inventory ? ["catalog_management"] : []),
          ...(shopping ? ["instagram_shopping_tag_products"] : []),
        ].join(","),
        auth_type: "rerequest",
        state,
      }).toString();
      return NextResponse.redirect(authorization);
    }

    if (!config?.clientId) throw new BadRequestError(serverMessage("Platform not supported or not configured"));
    const redirectUri =
      platform === "bluesky" ? getBlueskyRedirectUri() : `${baseURL}/api/connect/callback/${platform}`;
    const analyticsScope = withAnalyticsScopes(platform, config.scope);
    const [analytics, inbox] = await Promise.all([
      analyticsScope !== config.scope && hasPlatformFeature(session.user.id, "POST_ANALYTICS", platform),
      Boolean(inboxAccountId) ||
        (inboxScopes.length > 0 && hasPlatformFeature(session.user.id, "SOCIAL_INBOX", platform)),
    ]);
    let reconnectAccountId: string | undefined;
    if (requestedReconnectId) {
      const authorized = Boolean(workspaceId || analytics || inbox);
      const features = authorized ? [] : await getUserFeatures(session.user.id);
      if (authorized || features.some((feature) => PILOT_CONNECTION_FEATURES.includes(feature))) {
        reconnectAccountId = requestedReconnectId;
      }
    }
    if (
      reconnectAccountId &&
      !(await prisma.connectedAccount.findFirst({
        where: {
          id: reconnectAccountId,
          userId,
          workspaceId,
          platform: platform === "x" ? { in: ["x", "twitter"] } : platform,
        },
        select: { id: true },
      }))
    )
      throw new BadRequestError("The connection to reconnect is unavailable.");
    const scopeWithAnalytics = analytics ? analyticsScope : config.scope;
    const scope = inbox
      ? [
          ...new Set([
            ...scopeWithAnalytics.split(/[\s,]+/u),
            ...inboxScopes,
            ...(platform === "threads" && engaged.includes("threads")
              ? ["threads_keyword_search", "threads_profile_discovery"]
              : []),
          ]),
        ].join(config.scope.includes(",") ? "," : " ")
      : scopeWithAnalytics;
    const state = createOAuthState(
      session.user.id,
      platform,
      source,
      inboxAccountId ?? undefined,
      analytics || inbox ? { scope, analytics, inbox } : undefined,
      { workspaceId: workspaceId ?? undefined, reconnectAccountId },
    );

    // Build authorization URL
    const authUrl = new URL(config.authUrl);
    const pilotConnection = Boolean(workspaceId || analytics || inbox || reconnectAccountId);
    if (platform !== "tiktok" || !pilotConnection) authUrl.searchParams.set("client_id", config.clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", scope);
    if ((analytics || inbox) && platform === "facebook") authUrl.searchParams.set("auth_type", "rerequest");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("response_type", config.responseType);

    // PKCE for platforms that require it
    let pkceCookieValue: string | undefined;
    if (config.requiresPkce) {
      const { codeVerifier, codeChallenge } = await generatePkce();
      authUrl.searchParams.set("code_challenge", codeChallenge);
      authUrl.searchParams.set("code_challenge_method", "S256");
      pkceCookieValue = codeVerifier;
    }

    // Platform-specific parameters
    switch (platform) {
      case "tiktok": {
        authUrl.searchParams.set("client_key", config.clientId);
        if (reconnectAccountId) authUrl.searchParams.set("disable_auto_auth", "1");
        break;
      }
      case "youtube": {
        authUrl.searchParams.set("access_type", "offline");
        authUrl.searchParams.set("prompt", "consent select_account");
        break;
      }
      case "instagram": {
        authUrl.searchParams.set("enable_fb_login", "0");
        authUrl.searchParams.set("force_authentication", "1");
        break;
      }
    }

    let destination = authUrl;
    if (platform === "bluesky" && pkceCookieValue) {
      try {
        const authorization = await pushBlueskyAuthorization(authUrl, state, pkceCookieValue);
        destination = authorization.destination;
        pkceCookieValue = authorization.session;
      } catch {
        await recordFunnelEvent(session.user.id, "social_connection_failed", {
          properties: { platform, source, reason: "authorization_request_failed" },
        });
        const errorUrl = new URL(getErrorRedirectUrl("unknown_error", baseURL));
        if (source) errorUrl.searchParams.set("source", source);
        if (workspaceId) errorUrl.searchParams.set("workspace", workspaceId);
        return NextResponse.redirect(errorUrl);
      }
    }

    const response = NextResponse.redirect(destination.toString());
    authLogger.info({ platform, userId: session.user.id }, "OAuth connection started");
    if (pkceCookieValue) {
      setPkceCookie(response, pkceCookieValue, platform);
    }
    return response;
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "social_connection_failed", {
        properties: { platform: measurementPlatform, source, reason: measurementFailure(error) },
      });
    return handleApiError(error, request);
  }
}
