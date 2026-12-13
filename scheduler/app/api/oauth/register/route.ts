import { NextResponse, type NextRequest } from "next/server";

import { oauthError } from "@/lib/i18n/oauth-display";
import { serverMessage } from "@/lib/i18n/server";

import { createLogger, serializeError } from "@/lib/logger";
import { isAllowedMcpRedirectUri, validateMcpScope } from "@/lib/mcp/config";
import { registerClient } from "@/lib/mcp/oauth";

const log = createLogger("api:oauth:register");

/**
 * POST /oauth/register — Dynamic Client Registration (RFC 7591).
 * MCP clients call this to register themselves before starting the OAuth flow.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return oauthError(req, "invalid_client_metadata", serverMessage("Invalid request"), { status: 400 });
    }

    const clientName =
      typeof body.client_name === "string" && body.client_name.trim()
        ? body.client_name.trim()
        : typeof body.software_id === "string" && body.software_id.trim()
          ? body.software_id.trim()
          : "MCP Client";

    const tokenEndpointAuthMethod =
      body.token_endpoint_auth_method === "none" ? "none" : body.token_endpoint_auth_method || "client_secret_post";
    if (tokenEndpointAuthMethod !== "client_secret_post" && tokenEndpointAuthMethod !== "none") {
      return oauthError(
        req,
        "invalid_client_metadata",
        serverMessage("token_endpoint_auth_method must be client_secret_post or none"),
        { status: 400 },
      );
    }

    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
      return oauthError(req, "invalid_client_metadata", serverMessage("redirect_uris is required"), { status: 400 });
    }

    for (const uri of redirectUris) {
      if (typeof uri !== "string") {
        return oauthError(req, "invalid_client_metadata", serverMessage("redirect_uris must be strings"), {
          status: 400,
        });
      }
      try {
        new URL(uri);
      } catch {
        return oauthError(
          req,
          "invalid_client_metadata",
          serverMessage("Invalid redirect URI: {{uri}}", { uri: uri }),
          { status: 400 },
        );
      }
      if (!isAllowedMcpRedirectUri(uri)) {
        return oauthError(
          req,
          "invalid_client_metadata",
          serverMessage("Redirect URI must use HTTPS, HTTP loopback, or an approved native-app callback: {{uri}}", {
            uri: uri,
          }),
          { status: 400 },
        );
      }
    }

    const scopeResult = validateMcpScope(typeof body.scope === "string" ? body.scope : undefined);
    if (!scopeResult.ok) {
      return oauthError(
        req,
        "invalid_client_metadata",
        serverMessage("Unsupported scope(s): {{scopes}}", { scopes: scopeResult.unsupported.join(", ") }),
        { status: 400 },
      );
    }

    const { clientId, clientSecret } = await registerClient({
      name: clientName,
      redirectUris,
      scope: scopeResult.scope,
      tokenEndpointAuthMethod,
    });

    return NextResponse.json(
      {
        client_id: clientId,
        ...(clientSecret ? { client_secret: clientSecret } : {}),
        client_name: clientName,
        redirect_uris: redirectUris,
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: tokenEndpointAuthMethod,
        scope: scopeResult.scope,
      },
      { status: 201 },
    );
  } catch (error) {
    log.error({ err: serializeError(error) }, "Client registration error");
    return oauthError(req, "server_error", serverMessage("Internal server error"), { status: 500 });
  }
}
