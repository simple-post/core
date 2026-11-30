import { headers } from "next/headers";

import { auth } from "@/lib/auth/auth";
import { hasFeature } from "@/lib/features";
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
  return <OAuthConsent allowReadOnly={isPersonalMuseClient(clientId)} teamWorkspacesEnabled={teamWorkspacesEnabled} />;
}
