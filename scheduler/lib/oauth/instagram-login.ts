export const INSTAGRAM_UNIFIED_GRAPH = "https://graph.facebook.com/v27.0";

export function instagramUnifiedConfig() {
  const configId = process.env.INSTAGRAM_UNIFIED_CONFIG_ID?.trim();
  const clientId = process.env.INSTAGRAM_UNIFIED_CLIENT_ID?.trim();
  const clientSecret = process.env.INSTAGRAM_UNIFIED_CLIENT_SECRET?.trim();
  if ((configId || clientId || clientSecret) && !(configId && clientId && clientSecret))
    throw new Error("Instagram Unified Login requires its configuration ID and both Meta app credentials.");
  return configId && clientId && clientSecret ? { configId, clientId, clientSecret } : null;
}

export function usesInstagramUnifiedLogin(metadata: unknown): boolean {
  return (
    !!metadata && typeof metadata === "object" && "instagramLogin" in metadata && metadata.instagramLogin === "unified"
  );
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
