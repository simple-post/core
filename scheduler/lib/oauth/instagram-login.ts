import { authLogger } from "@/lib/logger";

export const INSTAGRAM_UNIFIED_GRAPH = "https://graph.facebook.com/v27.0";

export function instagramUnifiedConfig() {
  const configId = process.env.INSTAGRAM_UNIFIED_CONFIG_ID?.trim();
  const clientId = process.env.INSTAGRAM_UNIFIED_CLIENT_ID?.trim();
  const clientSecret = process.env.INSTAGRAM_UNIFIED_CLIENT_SECRET?.trim();
  if ((configId || clientId || clientSecret) && !(configId && clientId && clientSecret))
    authLogger.warn("Instagram Unified Login is incompletely configured. Using Instagram Login for new attempts.");
  return configId && clientId && clientSecret ? { configId, clientId, clientSecret } : null;
}

export function usesInstagramUnifiedLogin(metadata: unknown): boolean {
  return (
    !!metadata && typeof metadata === "object" && "instagramLogin" in metadata && metadata.instagramLogin === "unified"
  );
}

export function instagramUnifiedLegacyIds(metadata: unknown): string[] {
  if (!metadata || typeof metadata !== "object" || !("instagramLegacyAccountIds" in metadata)) return [];
  const { instagramLegacyAccountIds: ids } = metadata;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && /^\d+$/u.test(id)) : [];
}

export function instagramUnifiedAuthorizationUrl(
  config: NonNullable<ReturnType<typeof instagramUnifiedConfig>>,
  redirectUri: string,
  state: string,
) {
  const url = new URL("https://www.facebook.com/v27.0/dialog/oauth");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    config_id: config.configId,
    redirect_uri: redirectUri,
    response_type: "code",
    override_default_response_type: "true",
    prompt: "login",
    state,
  }).toString();
  return url;
}
