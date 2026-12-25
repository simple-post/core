const mockEngaged = jest.fn(async () => true);
jest.mock("@/lib/engagement", () => ({
  hasEngagement: jest.fn(async () => true),
  requireEngagement: async () => {
    if (!(await mockEngaged())) throw new NotFoundError();
  },
}));
import { NextRequest } from "next/server";

import { GET, POST } from "@/app/api/v1/accounts/[id]/mention-candidates/route";
import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { prisma } from "@/lib/prisma";
import { NotFoundError } from "@/lib/utils/errors";

jest.mock("@/lib/billing/subscriptions", () => ({ assertActiveSubscription: jest.fn() }));
jest.mock("@/lib/oauth/credential-health", () => ({
  refreshConnectedAccountIfNeeded: async (account: unknown) => ({ account }),
}));
jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: async () => ({ user: { id: "user" } }) }));
jest.mock("@/lib/workspaces/connections", () => ({
  workspaceConnections: async (_: string, workspaceId: string | null) => ({
    userId: "owner",
    workspaceId,
    canEdit: true,
  }),
}));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  decryptConnectedAccountSecrets: (account: object) => ({ ...account, accessToken: "private-token" }),
}));
jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: jest.fn() } } }));
const find = prisma.connectedAccount.findFirst as jest.Mock;
const params = { params: Promise.resolve({ id: "account" }) };
const request = (query: string) =>
  new NextRequest(`https://simplepost.test/api/v1/accounts/account/mention-candidates?${query}`);
const originalFetch = global.fetch;
const originalFlag = process.env.LINKEDIN_MENTION_LOOKUP;
beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = jest.fn();
  process.env.LINKEDIN_MENTION_LOOKUP = "true";
});
afterEach(() => {
  global.fetch = originalFetch;
  if (originalFlag === undefined) delete process.env.LINKEDIN_MENTION_LOOKUP;
  else process.env.LINKEDIN_MENTION_LOOKUP = originalFlag;
});
it("requires the selected workspace account, Page identity and granted permission before calling LinkedIn", async () => {
  find.mockResolvedValueOnce(null).mockResolvedValueOnce({
    platform: "linkedin",
    platformAccountId: "urn:li:organization:1",
    scope: "w_organization_social",
  });
  const missing = await GET(request("q=alex"), params);
  expect(missing.status).toBe(404);
  expect(find).toHaveBeenCalledWith({
    where: { id: "account", userId: "owner", workspaceId: null, platform: "linkedin" },
  });
  const denied = await GET(request("q=alex&workspace=team"), params);
  expect(denied.status).toBe(400);
  expect(find).toHaveBeenCalledWith({
    where: { id: "account", userId: "owner", workspaceId: "team", platform: "linkedin" },
  });
  expect(fetch).not.toHaveBeenCalled();
});
it("only returns mentionable names and IDs from a single follower lookup", async () => {
  find.mockResolvedValue({
    platform: "linkedin",
    platformAccountId: "urn:li:organization:1",
    scope: "r_organization_followers",
  });
  (fetch as jest.Mock).mockResolvedValue(
    Response.json({
      elements: [
        { firstName: "Alex", lastName: "Jones", member: "urn:li:person:X", headline: "private" },
        { member: "invalid", firstName: "Other" },
      ],
    }),
  );
  const result = await GET(request("q=alex"), params);
  expect(await result.json()).toEqual({ candidates: [{ name: "Alex Jones", urn: "urn:li:person:X" }] });
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = (fetch as jest.Mock).mock.calls[0][0] as URL;
  expect(url.searchParams.get("organization")).toBe("urn:li:organization:1");
  expect(result.headers.get("Cache-Control")).toContain("no-store");
  expect(assertActiveSubscription).not.toHaveBeenCalled();
});

it("accepts a workspace-scoped browser POST and rejects cross-origin and malformed requests before lookup", async () => {
  const post = (body: string, origin?: string, type = "application/json") =>
    new NextRequest(request("").url, {
      method: "POST",
      headers: { "content-type": type, ...(origin && { origin }) },
      body,
    });
  const body = JSON.stringify({ query: "alex", mode: "search", workspaceId: "team" });
  const crossOrigin = await POST(post(body, "https://foreign.example"), params);
  const wrongContentType = await POST(post(body, undefined, "text/plain"), params);
  const malformed = await POST(post("{"), params);
  expect(crossOrigin.status).toBe(403);
  expect(wrongContentType.status).toBe(400);
  expect(malformed.status).toBe(400);
  expect(find).not.toHaveBeenCalled();
  find.mockResolvedValue({
    platform: "linkedin",
    platformAccountId: "urn:li:organization:1",
    scope: "r_organization_followers",
  });
  (fetch as jest.Mock).mockResolvedValue(
    Response.json({ elements: [{ member: "urn:li:person:X", firstName: "Alex" }] }),
  );
  const result = await POST(post(body), params);
  expect(find).toHaveBeenCalledWith({ where: { id: "account", userId: "owner", workspaceId: "team" } });
  expect(await result.json()).toEqual({ candidates: [{ id: "urn:li:person:X", name: "Alex" }] });
  expect(result.headers.get("Cache-Control")).toContain("no-store");
});

it("answers like a missing route without advanced engagement, before reading the request", async () => {
  mockEngaged.mockResolvedValue(false);
  const url = "https://simplepost.test/api/v1/accounts/account/mention-candidates";
  const post = new NextRequest(url, { method: "POST", body: "{" });
  for (const response of [await GET(request("q=alex"), params), await POST(post, params)]) {
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "Resource not found" });
  }
  expect(find).not.toHaveBeenCalled();
});
