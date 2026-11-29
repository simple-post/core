import { env } from "@/lib/env";

export const OIDC_SCOPES = ["openid", "email"] as const;
export const MCP_SCOPES = ["accounts:read", "posts:read", "posts:validate", "posts:write"] as const;
// Keep legacy and omitted grants personal. A client must explicitly request workspace access.
export const WORKSPACE_MCP_SCOPES = ["workspaces:read", "workspaces:write"] as const;
const ALL_MCP_SCOPES = [...MCP_SCOPES, ...WORKSPACE_MCP_SCOPES] as const;
export const DEFAULT_MCP_AUTHORIZATION_SCOPES = [...OIDC_SCOPES, ...MCP_SCOPES] as const;
export const MCP_AUTHORIZATION_SCOPES = [...OIDC_SCOPES, ...ALL_MCP_SCOPES] as const;
export const DEFAULT_MCP_SCOPE = DEFAULT_MCP_AUTHORIZATION_SCOPES.join(" ");

export type McpScope = (typeof ALL_MCP_SCOPES)[number];
export type McpAuthorizationScope = (typeof MCP_AUTHORIZATION_SCOPES)[number];
export type McpAccessMode = "read_only" | "read_write";

/** Consent can narrow the requested grant, never add permissions to it. */
export function applyMcpAccessMode(scope: string, mode: McpAccessMode): string | null {
  if (!scope.trim()) return null;
  // MCP validation/preview can import media even without imageFit, so they are
  // mixed read/write tools and are excluded from a genuinely read-only grant.
  const scopes = parseMcpAuthorizationScopes(scope).filter(
    (item) =>
      mode !== "read_only" || (item !== "posts:write" && item !== "posts:validate" && item !== "workspaces:write"),
  );
  // An empty persisted scope is interpreted as a legacy full grant. Never emit one.
  return scopes.length > 0 ? scopes.join(" ") : null;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const CURSOR_MCP_REDIRECT_URI = "cursor://anysphere.cursor-mcp/oauth/callback";

export function getAppBaseUrl(): string {
  return env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
}

export function getMcpResourceUrl(): string {
  return `${getAppBaseUrl()}/mcp`;
}

export function getMcpDocumentationUrl(): string {
  return `${getAppBaseUrl()}/mcp-docs`;
}

export function getOidcUserInfoUrl(): string {
  return `${getAppBaseUrl()}/api/oauth/userinfo`;
}

export function getOidcJwksUrl(): string {
  return `${getAppBaseUrl()}/api/oauth/jwks`;
}

export function parseMcpScopes(scope?: string | null): McpScope[] {
  if (!scope?.trim()) return [...MCP_SCOPES];

  const requested = scope
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);

  return requested.filter((item): item is McpScope => ALL_MCP_SCOPES.includes(item as McpScope));
}

export function parseMcpAuthorizationScopes(scope?: string | null): McpAuthorizationScope[] {
  if (!scope?.trim()) return [...DEFAULT_MCP_AUTHORIZATION_SCOPES];

  const requested = scope
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);

  return requested.filter((item): item is McpAuthorizationScope =>
    MCP_AUTHORIZATION_SCOPES.includes(item as McpAuthorizationScope),
  );
}

export function validateMcpScope(
  scope?: string | null,
): { ok: true; scope: string } | { ok: false; unsupported: string[] } {
  if (!scope?.trim()) return { ok: true, scope: DEFAULT_MCP_SCOPE };

  const requested = scope
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const unsupported = requested.filter((item) => !MCP_AUTHORIZATION_SCOPES.includes(item as McpAuthorizationScope));

  if (unsupported.length > 0) {
    return { ok: false, unsupported };
  }

  return { ok: true, scope: [...new Set(requested)].join(" ") };
}

export function hasMcpScope(grantedScope: string | null | undefined, requiredScope: McpScope): boolean {
  return parseMcpScopes(grantedScope).includes(requiredScope);
}

export function hasMcpAuthorizationScope(
  grantedScope: string | null | undefined,
  requiredScope: McpAuthorizationScope,
): boolean {
  return parseMcpAuthorizationScopes(grantedScope).includes(requiredScope);
}

export function isMcpScopeSubset(requestedScope: string, allowedScope?: string | null): boolean {
  const allowed = new Set(parseMcpAuthorizationScopes(allowedScope));
  return parseMcpAuthorizationScopes(requestedScope).every((scope) => allowed.has(scope));
}

export function canUpgradeLegacyMcpClientScope(requestedScope: string, registeredScope?: string | null): boolean {
  const registered = new Set(parseMcpAuthorizationScopes(registeredScope));
  const requested = parseMcpAuthorizationScopes(requestedScope);
  const missing = requested.filter((scope) => !registered.has(scope));

  if (missing.length === 0 || missing.some((scope) => !["openid", "email", "posts:read"].includes(scope))) {
    return false;
  }

  return (
    !missing.includes("posts:read") ||
    (registered.has("accounts:read") && registered.has("posts:validate") && registered.has("posts:write"))
  );
}

/** Existing full-access clients can step up when the user explicitly grants workspace scopes. */
export function canUpgradeLegacyWorkspaceScope(requestedScope: string, registeredScope: string | null | undefined) {
  const registered = new Set(parseMcpAuthorizationScopes(registeredScope));
  const missing = parseMcpAuthorizationScopes(requestedScope).filter((permission) => !registered.has(permission));
  return (
    MCP_SCOPES.every((scope) => registered.has(scope)) &&
    missing.length > 0 &&
    missing.every((scope) => scope === "workspaces:read" || scope === "workspaces:write")
  );
}

export function resolveMcpResource(resource?: string | null): string {
  const expectedResource = getMcpResourceUrl();
  if (!resource?.trim()) return expectedResource;
  if (resource === expectedResource) return resource;

  throw new Error(`Unsupported MCP resource: ${resource}`);
}

export function isAllowedMcpRedirectUri(uri: string): boolean {
  // Cursor is migrating desktop MCP OAuth from this native callback to an
  // HTTP loopback callback. Keep the exact legacy URI available during the
  // rollout without allowing arbitrary custom schemes.
  if (uri === CURSOR_MCP_REDIRECT_URI) return true;

  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }

  if (parsed.hash) return false;

  if (parsed.protocol === "https:") {
    return true;
  }

  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname) || LOOPBACK_HOSTS.has(parsed.host);
  return isLoopback && parsed.protocol === "http:";
}
