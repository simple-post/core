import { NextRequest } from "next/server";

import { auth } from "@/lib/auth/auth";
import { hasFeature } from "@/lib/features";
import { authenticateMcpToken } from "@/lib/mcp/oauth";
import { getSession, requireAuth } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: jest.fn() } } }));
jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ auth: { api: { getSession: jest.fn() } } }));
jest.mock("@/lib/mcp/oauth", () => ({ isMcpToken: () => true, authenticateMcpToken: jest.fn() }));
jest.mock("@/lib/billing/subscriptions", () => ({ assertActiveSubscription: jest.fn(), assertPlanFeature: jest.fn() }));
jest.mock("@/lib/logger/request-context", () => ({ rememberRequestUser: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue(null);
  jest.mocked(authenticateMcpToken).mockResolvedValue({
    user: { id: "review" },
    session: { scope: "accounts:read posts:read", enforceRestScopes: true },
  } as never);
  jest.mocked(auth.api.getSession).mockResolvedValue({ user: { id: "browser-user" } } as never);
});

it.each([requireAuth, getSession])(
  "does not let a restricted bearer fall back to browser permissions",
  async (authenticate) => {
    const req = new NextRequest("http://localhost:3000/api/v1/posts", {
      method: "POST",
      headers: { authorization: "Bearer sp_mcp_review", cookie: "session=broader-browser" },
    });
    await expect(authenticate(req)).rejects.toMatchObject({ statusCode: 403 });
    expect(auth.api.getSession).not.toHaveBeenCalled();
  },
);

it("still authenticates an allowed read without changing the browser/API/CLI paths", async () => {
  const req = new NextRequest("http://localhost:3000/api/v1/accounts", {
    headers: { authorization: "Bearer sp_mcp_review" },
  });
  await expect(requireAuth(req)).resolves.toMatchObject({ user: { id: "review" } });
  expect(auth.api.getSession).not.toHaveBeenCalled();
});

it.each([false, undefined])("preserves existing non-Muse REST access (%s)", async (enforceRestScopes) => {
  jest.mocked(authenticateMcpToken).mockResolvedValue({
    user: { id: "existing-client" },
    session: { scope: "accounts:read", enforceRestScopes },
  } as never);
  const req = new NextRequest("http://localhost:3000/api/v1/posts", {
    method: "POST",
    headers: { authorization: "Bearer sp_mcp_existing" },
  });
  await expect(requireAuth(req)).resolves.toMatchObject({ user: { id: "existing-client" } });
  expect(auth.api.getSession).not.toHaveBeenCalled();
});

it("keeps Muse enforcement after its client is removed from the deployment allowlist", async () => {
  delete process.env.MUSE_OAUTH_CLIENT_IDS;
  const req = new NextRequest("http://localhost:3000/api/v1/posts", {
    method: "POST",
    headers: { authorization: "Bearer sp_mcp_review" },
  });
  await expect(requireAuth(req)).rejects.toMatchObject({ statusCode: 403 });
});

it.each([
  ["/api/v1/accounts", "GET", "accounts:read", "posts:read"],
  ["/api/v1/accounts?workspace=team-a", "GET", "accounts:read", "posts:read"],
  ["/api/v1/social/items/id/like", "PUT", "posts:write", "posts:read"],
  ["/api/v1/social/items/id/like?workspace=team-a", "PUT", "posts:write", "posts:read"],
  ["/api/connect/instagram", "GET", "posts:write", "posts:read"],
  ["/api/connect/instagram?workspace=team-a", "GET", "posts:write", "posts:read"],
])(
  "uses the same scope for personal and workspace requests to %s",
  async (path, method, requiredScope, insufficientScope) => {
    const req = new NextRequest(`http://localhost:3000${path}`, {
      method,
      headers: { authorization: "Bearer sp_mcp_existing", cookie: "session=broader-browser" },
    });
    jest.mocked(authenticateMcpToken).mockResolvedValue({
      user: { id: "existing-client" },
      session: { scope: insufficientScope, enforceRestScopes: false },
    } as never);
    await expect(requireAuth(req)).rejects.toMatchObject({ statusCode: 403 });

    jest.mocked(authenticateMcpToken).mockResolvedValue({
      user: { id: "existing-client" },
      session: { scope: requiredScope, enforceRestScopes: false },
    } as never);
    await expect(requireAuth(req)).resolves.toMatchObject({ user: { id: "existing-client" } });
    expect(auth.api.getSession).not.toHaveBeenCalled();
  },
);

it("does not turn a workspace-only grant into personal REST access", async () => {
  jest.mocked(authenticateMcpToken).mockResolvedValue({
    user: { id: "workspace-reader" },
    session: { scope: "workspaces:read", enforceRestScopes: false },
  } as never);
  const req = new NextRequest("http://localhost:3000/api/v1/posts", {
    method: "POST",
    headers: { authorization: "Bearer sp_mcp_workspace" },
  });
  await expect(requireAuth(req)).rejects.toMatchObject({ statusCode: 403 });
  expect(auth.api.getSession).not.toHaveBeenCalled();
});

it("checks the account scope and team feature for account reads without a workspace query", async () => {
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({ workspaceId: "team-a" } as never);
  jest.mocked(hasFeature).mockResolvedValue(true);
  const request = new NextRequest("http://localhost:3000/api/v1/accounts/id/tiktok/creator-info", {
    headers: { authorization: "Bearer sp_mcp_existing" },
  });
  jest.mocked(authenticateMcpToken).mockResolvedValue({
    user: { id: "owner" },
    session: { scope: "posts:read", enforceRestScopes: false },
  } as never);
  await expect(requireAuth(request)).rejects.toMatchObject({ statusCode: 403 });

  jest.mocked(authenticateMcpToken).mockResolvedValue({
    user: { id: "owner" },
    session: { scope: "accounts:read", enforceRestScopes: false },
  } as never);
  await expect(requireAuth(request)).resolves.toMatchObject({ user: { id: "owner" } });
  expect(auth.api.getSession).not.toHaveBeenCalled();
});
