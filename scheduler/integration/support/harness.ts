/**
 * Shared fixtures and clients for tests that drive the web API and the MCP
 * server as the same user against the integration database.
 *
 * - `web(userId)` calls the real `app/api/**` route handlers with a browser
 *   session (see `web-auth.ts`), so the production middleware and services run.
 * - `mcp(token)` calls tools through the real `/mcp` route with a real OAuth
 *   access token row, so scopes, billing and feature gating run as in production.
 *
 * Test files declare the module mocks from `mocks.ts` (jest.mock is hoisted
 * per file, so the support module cannot register them).
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";

import { generateAccessToken, hashValue } from "@/lib/mcp/oauth";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { modernRequest, POST as mcpRoute } from "@/tests/mcp-request";

import { TEST_USER_HEADER } from "./mocks";

import type { Feature } from "@prisma/client";

export const FULL_SCOPE = "accounts:read posts:read posts:validate posts:write";
export const DAY_MS = 86_400_000;

export type Billing = "trial" | "expired" | "none";

/** Creates a user with feature grants and a billing state. Ids must be unique per test file. */
export async function createUser(
  id: string,
  { features = [], billing = "trial" }: { features?: Feature[]; billing?: Billing } = {},
) {
  const expiresAt =
    billing === "trial"
      ? new Date(Date.now() + 14 * DAY_MS)
      : billing === "expired"
        ? new Date(Date.now() - DAY_MS)
        : null;
  return prisma.user.create({
    data: {
      id,
      name: id,
      email: `${id}@example.invalid`,
      ...(features.length > 0 && { features: { create: features.map((feature) => ({ feature })) } }),
      ...(expiresAt && {
        freeTrial: { create: { startsAt: new Date(expiresAt.getTime() - 14 * DAY_MS), expiresAt } },
      }),
    },
  });
}

/** Grants or revokes features on an existing user. */
export async function setFeatures(userId: string, features: Feature[]) {
  await prisma.userFeature.deleteMany({ where: { userId } });
  if (features.length > 0)
    await prisma.userFeature.createMany({ data: features.map((feature) => ({ userId, feature })) });
}

export async function connectAccount(
  userId: string,
  id: string,
  platform: string,
  extra: { workspaceId?: string; username?: string; displayName?: string } = {},
) {
  return prisma.connectedAccount.create({
    data: {
      id,
      userId,
      platform,
      platformAccountId: `${id}-native`,
      ...(extra.workspaceId && { workspaceId: extra.workspaceId }),
      ...(extra.username && { username: extra.username }),
      ...(extra.displayName && { displayName: extra.displayName }),
      ...encryptConnectedAccountSecrets({ accessToken: "fixture" }),
    },
  });
}

/** Mints a real MCP access token for the user. One OAuth client per user. */
export async function mintMcpToken(userId: string, scope = FULL_SCOPE) {
  const token = generateAccessToken();
  await prisma.mcpOAuthClient.upsert({
    where: { clientId: `client-${userId}` },
    create: { clientId: `client-${userId}`, name: "Integration client", redirectUris: [] },
    update: {},
  });
  await prisma.mcpAccessToken.create({
    data: {
      clientId: `client-${userId}`,
      userId,
      tokenHash: hashValue(token),
      scope,
      expiresAt: new Date(Date.now() + DAY_MS),
    },
  });
  return token;
}

/** Removes users created by a test file, with their OAuth clients. Cascades remove everything else. */
export async function removeUsers(ids: string[]) {
  await prisma.mcpOAuthClient.deleteMany({ where: { clientId: { in: ids.map((id) => `client-${id}`) } } });
  // Released workspace deliveries reference team reviews without a cascade, so posts go first.
  await prisma.post.deleteMany({ where: { userId: { in: ids } } });
  // Queued storage deletions keep their user ID after the user is gone.
  await prisma.storageDeletion.deleteMany({ where: { userId: { in: ids } } });
  // Workspaces cascade from their creator; accounts and the rest cascade from users.
  await prisma.teamWorkspace.deleteMany({ where: { creatorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

// ---------------------------------------------------------------------------
// MCP client
// ---------------------------------------------------------------------------

export type ToolResult = {
  _meta?: Record<string, unknown>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
  /** Set when the server answered with a JSON-RPC error (for example an unknown tool) instead of a tool result. */
  protocolError?: { code: number; message: string };
};

export function errorText(result: ToolResult) {
  return result.protocolError?.message ?? (result.content ?? []).map((part) => part.text ?? "").join("\n");
}

/**
 * Posts one JSON-RPC request to the real /mcp route. The response is re-parsed
 * from text so results are plain objects of this realm; Jest cannot diff objects
 * created by the route's JSON parser when an assertion fails.
 */
async function rpc(method: string, params: Record<string, unknown>, token: string) {
  const response = await mcpRoute(modernRequest(method, params, token));
  return JSON.parse(await response.text()) as {
    result?: Record<string, unknown>;
    error?: { code: number; message: string };
  };
}

export function mcp(token: string) {
  async function raw(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const payload = await rpc("tools/call", { name, arguments: args }, token);
    if (payload.error) return { isError: true, protocolError: payload.error };
    if (!payload.result) throw new Error(`${name} returned neither a result nor an error`);
    return payload.result as ToolResult;
  }
  return {
    /** Calls a tool and returns the raw result, including tool and protocol errors. */
    raw,
    /** Calls a tool and returns its structured content. Fails the test on any error. */
    async call<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
      const result = await raw(name, args);
      if (result.isError) throw new Error(`${name} failed: ${errorText(result)}`);
      return result.structuredContent as T;
    },
    async listTools(): Promise<
      { name: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown> }[]
    > {
      const payload = await rpc("tools/list", {}, token);
      if (!payload.result) throw new Error(`tools/list failed: ${JSON.stringify(payload.error ?? payload)}`);
      return payload.result.tools as never;
    },
  };
}

// ---------------------------------------------------------------------------
// Web client: resolves a URL path to its app router handler.
// ---------------------------------------------------------------------------

const APP_DIR = path.resolve(__dirname, "../../app");

function resolveRoute(pathname: string) {
  const segments = pathname.split("/").filter(Boolean);
  const params: Record<string, string> = {};
  let directory = APP_DIR;
  for (const segment of segments) {
    if (existsSync(path.join(directory, segment))) {
      directory = path.join(directory, segment);
      continue;
    }
    const dynamic = readdirSync(directory).find((name) => /^\[[^.\]]+\]$/.test(name));
    if (!dynamic) throw new Error(`No route for ${pathname} (stopped at ${segment})`);
    params[dynamic.slice(1, -1)] = decodeURIComponent(segment);
    directory = path.join(directory, dynamic);
  }
  const file = path.join(directory, "route.ts");
  if (!existsSync(file)) throw new Error(`No route.ts for ${pathname}`);
  return { file, params };
}

export type WebResponse<T = Record<string, unknown>> = { status: number; body: T };

export function web(userId: string) {
  async function request<T = Record<string, unknown>>(
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<WebResponse<T>> {
    const target = new URL(url, "http://localhost");
    const { file, params } = resolveRoute(target.pathname);
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires -- route modules are resolved at runtime.
    const handler = require(file)[method];
    if (typeof handler !== "function") throw new Error(`${method} is not exported by ${file}`);
    const response: Response = await handler(
      new NextRequest(target, {
        method,
        headers: {
          [TEST_USER_HEADER]: userId,
          ...(body !== undefined && { "content-type": "application/json" }),
          ...headers,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve(params) },
    );
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Non-JSON responses are returned as text.
    }
    return { status: response.status, body: parsed as T };
  }
  /** Fails the test unless the response is 2xx. */
  async function ok<T = Record<string, unknown>>(method: string, url: string, body?: unknown) {
    const response = await request<T>(method, url, body);
    if (response.status < 200 || response.status >= 300)
      throw new Error(`${method} ${url} returned ${response.status}: ${JSON.stringify(response.body)}`);
    return response.body;
  }
  return {
    request,
    get: <T = Record<string, unknown>>(url: string) => ok<T>("GET", url),
    post: <T = Record<string, unknown>>(url: string, body?: unknown) => ok<T>("POST", url, body ?? {}),
    patch: <T = Record<string, unknown>>(url: string, body?: unknown) => ok<T>("PATCH", url, body ?? {}),
    put: <T = Record<string, unknown>>(url: string, body?: unknown) => ok<T>("PUT", url, body ?? {}),
    delete: <T = Record<string, unknown>>(url: string, body?: unknown) => ok<T>("DELETE", url, body),
  };
}

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

/**
 * Sets environment variables for the current test file and restores them after
 * it. In-band runs share process.env between files, so a file must not leak
 * settings such as feature switches into the files that run after it.
 * `undefined` removes a variable.
 */
export function setFileEnv(values: Record<string, string | undefined>) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  const apply = (next: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  apply(values);
  afterAll(() => apply(previous));
}

// ---------------------------------------------------------------------------
// Time helpers
// ---------------------------------------------------------------------------

/** A whole-minute UTC instant `days` from now, at the given UTC hour. */
export function futureAt(days: number, hour = 9, minute = 0) {
  const date = new Date(Date.now() + days * DAY_MS);
  date.setUTCHours(hour, minute, 0, 0);
  return date.toISOString();
}

/**
 * Waits until the clock is past a stored timestamp. Post.updatedAt has
 * millisecond precision, so two writes in the same millisecond would look
 * unchanged to an optimistic-concurrency check. Call this before the write
 * that must make an earlier `updatedAt` stale.
 */
export async function waitPast(iso: string) {
  const target = new Date(iso).getTime() + 2;
  while (Date.now() < target) await new Promise((resolve) => setTimeout(resolve, target - Date.now()));
}

/**
 * Matches an array with exactly these members in any order. A post's accounts
 * come from a relation without an order, so account IDs and platforms in API
 * output have no guaranteed order on either client.
 */
export function sameMembers<T>(values: T[]) {
  const key = (items: unknown[]) => items.map((item) => JSON.stringify(item)).sort();
  return {
    asymmetricMatch: (actual: unknown) =>
      Array.isArray(actual) && JSON.stringify(key(actual)) === JSON.stringify(key(values)),
    toAsymmetricMatcher: () => `sameMembers(${JSON.stringify(values)})`,
  } as unknown as T[];
}
