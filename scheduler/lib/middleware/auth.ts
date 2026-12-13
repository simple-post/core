import { type NextRequest } from "next/server";

import { auth } from "@/lib/auth/auth";
import { assertActiveSubscription, assertPlanFeature, type BillingGateContext } from "@/lib/billing/subscriptions";
import { hashCliCredential, isCliToken } from "@/lib/cli/tokens";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { rememberRequestUser } from "@/lib/logger/request-context";
import { isRetiredMcpScope } from "@/lib/mcp/config";
import { authenticateMcpToken, isMcpToken } from "@/lib/mcp/oauth";
import { allowsMcpRestRequest, enforcesMcpRestScopes } from "@/lib/mcp/rest-scopes";
import { prisma } from "@/lib/prisma";
import { hashApiKey, isApiKey } from "@/lib/security/api-keys";
import { ForbiddenError, UnauthorizedError } from "@/lib/utils/errors";
import { assertSupportedAccounts, assertSupportedPost, youtubeUnsupported } from "@/lib/youtube/api-access";

/**
 * Authenticate via CLI bearer token (Authorization: Bearer sp_cli_...).
 * Returns a session-like object if valid, or null.
 */
async function authenticateCliToken(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return null;
  }

  const token = authHeader.slice("Bearer ".length);
  if (!isCliToken(token)) return null;
  const tokenHash = hashCliCredential(token);

  const cliToken = await prisma.cliToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!cliToken || cliToken.revokedAt || cliToken.expiresAt < new Date()) {
    return null;
  }

  // Update lastUsedAt (fire-and-forget)
  prisma.cliToken
    .update({
      where: { id: cliToken.id },
      data: { lastUsedAt: new Date() },
    })
    .catch(() => {});

  return {
    user: {
      id: cliToken.user.id,
      name: cliToken.user.name,
      email: cliToken.user.email,
      image: cliToken.user.image,
    },
    session: {
      id: cliToken.id,
      token: "cli",
      expiresAt: cliToken.expiresAt,
    },
  };
}

/**
 * Authenticate via MCP bearer token (Authorization: Bearer sp_mcp_...).
 * Returns a session-like object if valid, or null.
 */
async function authenticateMcpBearerToken(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return null;

  const token = authHeader.slice("Bearer ".length);
  if (!isMcpToken(token)) return null;

  const session = await authenticateMcpToken(token);
  if (!session) return null;
  const { scope } = session.session;
  const legacyWorkspaceGrant = scope.split(/\s+/).some((permission) => isRetiredMcpScope(permission));
  if (
    (session.session.enforceRestScopes || legacyWorkspaceGrant || enforcesMcpRestScopes(req)) &&
    !(await allowsMcpRestRequest(req, scope))
  ) {
    // A valid restricted bearer must never fall through to a broader browser session.
    throw new ForbiddenError(serverMessage("The connected app does not have permission for this request"));
  }
  // Some account reads take only an ID (for example the creator info endpoint).
  // A missing query parameter must not turn a workspace account into a personal one.
  const accountId = /^\/api\/v1\/accounts\/([a-z0-9_-]+)\//i.exec(req.nextUrl.pathname)?.[1];
  if (accountId && ["GET", "HEAD"].includes(req.method)) {
    const account = await prisma.connectedAccount.findFirst({
      where: { id: accountId, userId: session.user.id, workspaceId: { not: null } },
      select: { workspaceId: true },
    });
    const requestedWorkspace = req.nextUrl.searchParams.get("workspace");
    if (
      account?.workspaceId &&
      ((requestedWorkspace && requestedWorkspace !== account.workspaceId) ||
        !(await hasFeature(session.user.id, "TEAM_WORKSPACES")))
    ) {
      throw new ForbiddenError(serverMessage("The connected app does not have permission for this request"));
    }
  }
  return session;
}

/**
 * Authenticate via API key bearer token (Authorization: Bearer sp_api_...).
 * Returns a session-like object if valid, or null.
 */
async function authenticateApiKey(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return null;

  const token = authHeader.slice("Bearer ".length);
  if (!isApiKey(token)) return null;

  const tokenHash = hashApiKey(token);
  const apiKey = await prisma.apiKey.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!apiKey || apiKey.revokedAt) {
    return null;
  }

  // Update lastUsedAt (fire-and-forget)
  prisma.apiKey
    .update({
      where: { id: apiKey.id },
      data: { lastUsedAt: new Date() },
    })
    .catch(() => {});

  return {
    user: {
      id: apiKey.user.id,
      name: apiKey.user.name,
      email: apiKey.user.email,
      image: apiKey.user.image,
    },
    session: {
      id: apiKey.id,
      token: "api_key",
      expiresAt: new Date("9999-12-31T23:59:59.999Z"),
    },
  };
}

/**
 * Requires authentication and returns the session
 * Throws UnauthorizedError if not authenticated
 */
export async function requireAuth(
  req: NextRequest,
  billingContext: BillingGateContext = {},
  allowExpiredTrialRead = false,
) {
  async function assertAccess(userId: string, kind: "cli" | "api_key" | "mcp" | "browser") {
    const context = { ...billingContext, action: billingContext.action ?? `${kind}_authenticated_request` };
    await (kind === "cli" || kind === "api_key"
      ? assertPlanFeature(userId, kind === "cli" ? "cliAccess" : "apiAccess", context)
      : assertActiveSubscription(userId, context, {
          allowExpiredTrialRead: allowExpiredTrialRead && kind === "browser",
        }));
    if (kind !== "browser") {
      if (billingContext.platform === "youtube") youtubeUnsupported();
      if (billingContext.connectedAccountId) await assertSupportedAccounts(userId, [billingContext.connectedAccountId]);
      if (billingContext.postId) await assertSupportedPost(userId, billingContext.postId);
    }
  }
  // Try CLI bearer token first
  const cliSession = await authenticateCliToken(req);
  if (cliSession) {
    rememberRequestUser(req, cliSession.user);
    await assertAccess(cliSession.user.id, "cli");
    return cliSession;
  }

  // Try MCP bearer token
  const mcpSession = await authenticateMcpBearerToken(req);
  if (mcpSession) {
    rememberRequestUser(req, mcpSession.user);
    await assertAccess(mcpSession.user.id, "mcp");
    return mcpSession;
  }

  // Try API key bearer token
  const apiKeySession = await authenticateApiKey(req);
  if (apiKeySession) {
    rememberRequestUser(req, apiKeySession.user);
    await assertAccess(apiKeySession.user.id, "api_key");
    return apiKeySession;
  }

  // Fall back to session-based auth
  const session = await auth.api.getSession({ headers: req.headers });

  if (!session?.user?.id) {
    throw new UnauthorizedError(serverMessage("Authentication required"));
  }

  rememberRequestUser(req, session.user);
  await assertAccess(session.user.id, "browser");

  return session;
}

/** Opt in only on handlers that inspect saved workspace data, never on connection or mutation routes. */
export async function requireReadAuth(req: NextRequest, billingContext: BillingGateContext = {}) {
  return requireAuth(req, billingContext, req.method === "GET" || req.method === "HEAD");
}

/**
 * Gets the session without throwing if not authenticated.
 * Useful for optional authentication checks. Still throws ForbiddenError when a
 * valid scope-restricted MCP token is used on an endpoint its grant does not cover.
 */
export async function getSession(req: NextRequest) {
  const cliSession = await authenticateCliToken(req);
  if (cliSession) {
    rememberRequestUser(req, cliSession.user);
    return cliSession;
  }

  const mcpSession = await authenticateMcpBearerToken(req);
  if (mcpSession) {
    rememberRequestUser(req, mcpSession.user);
    return mcpSession;
  }

  const apiKeySession = await authenticateApiKey(req);
  if (apiKeySession) {
    rememberRequestUser(req, apiKeySession.user);
    return apiKeySession;
  }

  const session = await auth.api.getSession({ headers: req.headers });
  if (session?.user?.id) rememberRequestUser(req, session.user);
  return session;
}

/**
 * Requires a browser session managed by Better Auth.
 * API keys, CLI tokens, and MCP tokens are intentionally not accepted here.
 */
export async function requireBrowserSession(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });

  if (!session?.user?.id) {
    throw new UnauthorizedError(serverMessage("Authentication required"));
  }

  rememberRequestUser(req, session.user);
  return session;
}
