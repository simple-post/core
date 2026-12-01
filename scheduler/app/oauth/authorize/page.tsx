import { headers } from "next/headers";

import { auth } from "@/lib/auth/auth";
import { hasFeature } from "@/lib/features";
import { callbackProvider } from "@/lib/mcp/callback-provider";
import { canUpgradeLegacyMcpClientScope, isMcpScopeSubset, validateMcpScope } from "@/lib/mcp/config";
import { validateClient } from "@/lib/mcp/oauth";
import { isPersonalMuseClient } from "@/lib/mcp/personal-muse";

import { OAuthConsent } from "./oauth-consent";

export default async function OAuthAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clientId = typeof params.client_id === "string" ? params.client_id : undefined;
  const session = await auth.api.getSession({ headers: await headers() });
  const teamWorkspacesEnabled = !!session?.user.id && (await hasFeature(session.user.id, "TEAM_WORKSPACES"));
  const redirectUri = typeof params.redirect_uri === "string" ? params.redirect_uri : null;
  const requestedScope = typeof params.scope === "string" ? params.scope : null;
  const client = clientId && redirectUri ? await validateClient(clientId, redirectUri) : null;
  const url = redirectUri ? URL.parse(redirectUri) : null;
  const scope = validateMcpScope(requestedScope ?? client?.scope);
  const review =
    client &&
    redirectUri &&
    url &&
    scope.ok &&
    !Array.isArray(params.scope) &&
    (isMcpScopeSubset(scope.scope, client.scope) || canUpgradeLegacyMcpClientScope(scope.scope, client.scope))
      ? {
          clientId: client.clientId,
          name: client.name,
          provider: callbackProvider(url),
          redirectUri,
          destination: url.origin === "null" ? url.protocol + "//" + url.host : url.origin,
          requestedScope,
          scopes: scope.scope.split(" "),
        }
      : null;
  return (
    <OAuthConsent
      review={review}
      allowReadOnly={isPersonalMuseClient(clientId)}
      teamWorkspacesEnabled={teamWorkspacesEnabled}
    />
  );
}
