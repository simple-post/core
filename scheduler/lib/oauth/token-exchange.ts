import { authLogger } from "@/lib/logger";
import { getPlatformOAuthConfig } from "@/lib/oauth/config";
import { OAuthCallbackError } from "@/lib/oauth/errors";
import { readMetaError } from "@/lib/oauth/meta-error";
import type { OAuthTokenResponse } from "@/lib/oauth/types";

export async function exchangeCodeForToken(
  platform: string,
  code: string,
  redirectUri: string,
  codeVerifier?: string,
): Promise<OAuthTokenResponse> {
  const config = getPlatformOAuthConfig(platform)!;

  const body: Record<string, string> = {
    client_id: config.clientId,
    code,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  };

  switch (platform) {
    case "x": {
      if (codeVerifier) {
        body.code_verifier = codeVerifier;
      }
      break;
    }
    case "tiktok": {
      body.client_key = config.clientId;
      body.client_secret = config.clientSecret;
      break;
    }
    case "instagram": {
      body.client_secret = config.clientSecret;
      break;
    }
    case "slack": {
      delete body.grant_type;
      delete body.client_id;
      break;
    }
    case "vimeo": {
      // Both client credentials belong only in the HTTP Basic header.
      delete body.client_id;
      break;
    }
    case "pinterest": {
      body.client_secret = config.clientSecret;
      break;
    }
    default: {
      if (config.clientSecret) {
        body.client_secret = config.clientSecret;
      }
    }
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };

  if (config.requiresBasicAuth) {
    const credentials = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
    headers.Authorization = `Basic ${credentials}`;
  }

  const response = await fetch(config.tokenUrl, {
    ...(platform === "wordpress" && { redirect: "error" as const, signal: AbortSignal.timeout(15_000) }),
    method: "POST",
    headers,
    ...((platform === "vimeo" || platform === "slack") && {
      redirect: "error" as const,
      cache: "no-store" as const,
      signal: AbortSignal.timeout(15_000),
    }),
    body: new URLSearchParams(body),
  });

  if (!response.ok) {
    const providerError = platform === "instagram" ? await readMetaError(response) : undefined;
    authLogger.error(
      { platform, status: response.status, statusText: response.statusText, providerError },
      "Token exchange failed",
    );
    throw new OAuthCallbackError("token_exchange_failed", `Failed to exchange code for token: ${response.statusText}`);
  }

  const tokenData = await response.json();
  if (platform === "slack") {
    if (
      tokenData?.ok !== true ||
      tokenData.token_type !== "bot" ||
      typeof tokenData.access_token !== "string" ||
      !/^xoxb-[A-Za-z0-9_-]+$/u.test(tokenData.access_token) ||
      tokenData.is_enterprise_install === true ||
      tokenData.refresh_token ||
      tokenData.expires_in ||
      typeof tokenData.scope !== "string" ||
      !config.scope.split(",").every((scope) => tokenData.scope.split(",").includes(scope)) ||
      typeof tokenData.team?.id !== "string" ||
      typeof tokenData.authed_user?.id !== "string" ||
      typeof tokenData.bot_user_id !== "string"
    )
      throw new OAuthCallbackError(
        "token_exchange_failed",
        "Slack requires a workspace installation with a non-rotating bot token.",
      );
    // Discard all other response fields, including any user credentials.
    return {
      access_token: tokenData.access_token,
      scope: tokenData.scope,
      teamId: tokenData.team.id,
      botUserId: tokenData.bot_user_id,
      installerId: tokenData.authed_user.id,
    };
  }
  if (platform === "vimeo") {
    // Vimeo includes full user and application objects. Discard these here and
    // verify the token separately before committing any workspace connection.
    if (typeof tokenData?.access_token !== "string" || !tokenData.access_token.trim())
      throw new OAuthCallbackError("no_access_token", "Vimeo returned no access token.");
    return {
      access_token: tokenData.access_token,
      scope: typeof tokenData.scope === "string" ? tokenData.scope : undefined,
    };
  }
  if (platform === "instagram") {
    const token = tokenData.access_token ? tokenData : tokenData.data?.[0];
    if (typeof token?.access_token === "string") {
      const permissions = token.permissions;
      const scope = Array.isArray(permissions) ? permissions.join(",") : (permissions ?? token.scope);
      return { ...token, scope: typeof scope === "string" ? scope : undefined };
    }
  }
  return tokenData;
}
