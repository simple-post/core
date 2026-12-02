import { NextRequest } from "next/server";

import { GET } from "@/app/api/v1/accounts/[id]/mention-candidates/route";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/oauth/credential-health", () => ({
  refreshConnectedAccountIfNeeded: async (account: unknown) => ({ account }),
}));
jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: async () => ({ user: { id: "user" } }) }));
jest.mock("@/lib/workspaces/connections", () => ({
  workspaceConnections: async (_: string, workspaceId: string | null) => ({ userId: "owner", workspaceId }),
}));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  decryptConnectedAccountSecrets: () => ({ accessToken: "private-token" }),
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
  find
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ platformAccountId: "urn:li:organization:1", scope: "w_organization_social" });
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
  find.mockResolvedValue({ platformAccountId: "urn:li:organization:1", scope: "r_organization_followers" });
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
});
