import { type NextRequest, NextResponse } from "next/server";

import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { ensureTrialStarted } from "@/lib/billing/trial";
import { oauthError } from "@/lib/i18n/oauth-display";
import { serverMessage } from "@/lib/i18n/server";
import {
  applyMcpAccessMode,
  canUpgradeLegacyMcpClientScope,
  canUpgradeLegacyWorkspaceScope,
  getAppBaseUrl,
  hasMcpScope,
  isMcpScopeSubset,
  parseMcpAuthorizationScopes,
  resolveMcpResource,
  validateMcpScope,
} from "@/lib/mcp/config";
import { createAuthorizationCode, updateClientScope, validateClient } from "@/lib/mcp/oauth";
import { isPersonalMuseClient } from "@/lib/mcp/personal-muse";
import { hasTeamWorkspaceMcpAccess } from "@/lib/mcp/workspace-scope";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError, PaymentRequiredError } from "@/lib/utils/errors";

/**
 * POST /oauth/authorize — Process the consent form submission.
 * Called by the authorize page when the user approves access.
 */
export async function POST(req: NextRequest) {
  let measurementUserId: string | null = null;
  try {
    const session = await requireBrowserSession(req);
    measurementUserId = session.user.id;
    await recordFunnelEvent(measurementUserId, "assistant_authorization_started");
    const body = await req.json();

    const { client_id, redirect_uri, state, code_challenge, code_challenge_method, scope, resource, nonce } = body;
    if (
      [client_id, redirect_uri, state, code_challenge].some((value) => typeof value !== "string" || !value) ||
      (scope != null && typeof scope !== "string")
    ) {
      await recordFunnelEvent(measurementUserId, "assistant_authorization_failed", {
        properties: { reason: "invalid_request" },
      });
      return oauthError(req, "invalid_request", serverMessage("Missing required parameters"), { status: 400 });
    }

    if (code_challenge_method && code_challenge_method !== "S256") {
      await recordFunnelEvent(measurementUserId, "assistant_authorization_failed", {
        properties: { reason: "invalid_request" },
      });
      return oauthError(req, "invalid_request", serverMessage("Only S256 code_challenge_method is supported"), {
        status: 400,
      });
    }

    if (nonce != null && (typeof nonce !== "string" || nonce.length > 512)) {
      await recordFunnelEvent(measurementUserId, "assistant_authorization_failed", {
        properties: { reason: "invalid_request" },
      });
      return oauthError(req, "invalid_request", serverMessage("nonce must be a string of at most 512 characters"), {
        status: 400,
      });
    }

    // Validate client and redirect URI
    const client = await validateClient(client_id, redirect_uri);
    if (!client) {
      await recordFunnelEvent(measurementUserId, "assistant_authorization_failed", {
        properties: { reason: "invalid_request" },
      });
      return oauthError(req, "invalid_client", serverMessage("Unknown client or invalid redirect URI"), {
        status: 400,
      });
    }

    const museClient = isPersonalMuseClient(client.clientId);
    // Other clients retain the original requested-scope behavior, even if a
    // caller sends Muse-only form fields. Only a verified client can opt in.
    const accessMode = museClient ? (body.access_mode ?? "read_write") : "read_write";
    if (accessMode !== "read_only" && accessMode !== "read_write") {
      await recordFunnelEvent(measurementUserId, "assistant_authorization_failed", {
        properties: { reason: "invalid_request" },
      });
      return oauthError(req, "invalid_request", serverMessage("Unsupported access mode"), { status: 400 });
    }

    let resolvedResource: string;
    try {
      resolvedResource = resolveMcpResource(resource);
    } catch (error) {
      return oauthError(
        req,
        "invalid_target",
        typeof resource === "string"
          ? serverMessage("Unsupported MCP resource: {{resource}}", { resource })
          : error instanceof Error
            ? error.message
            : serverMessage("Unsupported MCP resource"),
        { status: 400 },
      );
    }

    // Workspace grants must appear in the authorization request so the consent screen can show them.
    const defaultClientScope = client.scope
      ?.split(/\s+/)
      .filter((entry) => entry !== "workspaces:read" && entry !== "workspaces:write")
      .join(" ");
    if (typeof scope !== "string" && client.scope?.trim() && !defaultClientScope?.trim())
      return oauthError(req, "invalid_scope", serverMessage("Request workspace access explicitly."), {
        status: 400,
      });
    const scopeResult = validateMcpScope(typeof scope === "string" ? scope : defaultClientScope);
    if (!scopeResult.ok) {
      await recordFunnelEvent(measurementUserId, "assistant_authorization_failed", {
        properties: { reason: "invalid_request" },
      });
      return oauthError(
        req,
        "invalid_scope",
        serverMessage("Unsupported scope(s): {{scopes}}", { scopes: scopeResult.unsupported.join(", ") }),
        { status: 400 },
      );
    }

    if (hasMcpScope(scopeResult.scope, "workspaces:write") && !hasMcpScope(scopeResult.scope, "workspaces:read")) {
      return oauthError(req, "invalid_scope", serverMessage("Workspace write access requires workspace read access."), {
        status: 400,
      });
    }

    const grantedScope = museClient ? applyMcpAccessMode(scopeResult.scope, accessMode) : scopeResult.scope;
    if (!grantedScope) {
      await recordFunnelEvent(measurementUserId, "assistant_authorization_failed", {
        properties: { reason: "invalid_request" },
      });
      return oauthError(req, "invalid_scope", serverMessage("The requested scopes do not support read-only access"), {
        status: 400,
      });
    }

    // Connector-first users return directly here after signing in and never
    // pass through the dashboard billing query that normally initializes a
    // first trial. Validate the OAuth request before granting access, then use
    // the same idempotent one-trial-ever helper as the dashboard.
    await ensureTrialStarted(session.user.id);
    try {
      await assertActiveSubscription(session.user.id, { action: "oauth_authorize" });
    } catch (error) {
      if (!(error instanceof PaymentRequiredError) || !(await hasTeamWorkspaceMcpAccess(session.user.id, grantedScope)))
        throw error;
    }

    if (!isMcpScopeSubset(scopeResult.scope, client.scope)) {
      const workspaceUpgrade =
        canUpgradeLegacyWorkspaceScope(scopeResult.scope, client.scope) &&
        (await hasTeamWorkspaceMcpAccess(session.user.id, grantedScope));
      // Existing ChatGPT dynamic clients registered before posts:read need a
      // one-time compatibility upgrade when the user approves the new scope.
      if (workspaceUpgrade) {
        await updateClientScope(
          client_id,
          [
            ...new Set([...parseMcpAuthorizationScopes(client.scope), ...parseMcpAuthorizationScopes(grantedScope)]),
          ].join(" "),
        );
      } else if (canUpgradeLegacyMcpClientScope(scopeResult.scope, client.scope)) {
        await updateClientScope(client_id, scopeResult.scope);
      } else {
        return oauthError(req, "invalid_scope", serverMessage("Requested scopes exceed registered client scopes"), {
          status: 400,
        });
      }
    }

    // Generate authorization code with the user's narrowed consent, not the original request.
    const code = await createAuthorizationCode({
      clientId: client_id,
      userId: session.user.id,
      redirectUri: redirect_uri,
      resource: resolvedResource,
      nonce: typeof nonce === "string" && nonce.length > 0 ? nonce : undefined,
      codeChallenge: code_challenge,
      codeChallengeMethod: code_challenge_method || "S256",
      scope: grantedScope,
      enforceRestScopes: museClient,
    });

    // RFC 9207 issuer identification prevents authorization-server mix-up
    // attacks and is required by clients such as Gemini CLI.
    const redirect = new URL(redirect_uri);
    redirect.searchParams.set("code", code);
    redirect.searchParams.set("state", state);
    redirect.searchParams.set("iss", getAppBaseUrl());

    return NextResponse.json({ redirectUrl: redirect.toString() });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "assistant_authorization_failed", {
        properties: { reason: measurementFailure(error) },
      });
    return handleApiError(error, req);
  }
}
