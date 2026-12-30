import { NextRequest } from "next/server";

import { GET } from "@/app/api/v1/accounts/[id]/instagram-search/route";
import { prisma } from "@/lib/prisma";
import { workspaceConnections } from "@/lib/workspaces/connections";

jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: async () => ({ user: { id: "actor" } }) }));
jest.mock("@/lib/features", () => ({ requireInstagramAdvanced: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: jest.fn() } } }));
jest.mock("@/lib/workspaces/connections", () => ({ workspaceConnections: jest.fn() }));
jest.mock("@/lib/security/connected-account-secrets", () => ({ decryptConnectedAccountSecrets: (a: unknown) => a }));

function request(scope: string, canConnect = true) {
  jest
    .mocked(workspaceConnections)
    .mockResolvedValue({ canConnect, canEdit: true, canManage: false, workspaceId: "team", userId: "owner" });
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({
    platformAccountId: "123",
    userId: "owner",
    workspaceId: "team",
    scope,
    tokenMetadata: { instagramLogin: "facebook" },
    accessToken: "sensitive",
  } as never);
  return GET(new NextRequest("https://example.test/api/v1/accounts/ig/instagram-search?kind=catalog"), {
    params: Promise.resolve({ id: "ig" }),
  });
}
afterEach(() => jest.restoreAllMocks());
it.each([true, false])("returns missing shopping access before lookup, canConnect %s", async (canConnect) => {
  const fetcher = jest.spyOn(global, "fetch");
  const response = await request("instagram_basic,instagram_content_publish", canConnect);
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ reason: "permission", canConnect, workspaceId: "team" });
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(fetcher).not.toHaveBeenCalled();
});
it("distinguishes a refused grant, an outage and an empty catalog", async () => {
  jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(Response.json({ error: { code: 10 } }, { status: 400 }))
    .mockResolvedValueOnce(new Response("sensitive", { status: 503 }))
    .mockResolvedValueOnce(Response.json({ available_catalogs: [] }));
  const scope = "instagram_basic instagram_shopping_tag_products";
  const forbidden = await request(scope);
  expect(await forbidden.json()).toMatchObject({ reason: "permission", canConnect: true });
  const outage = await request(scope);
  expect(await outage.json()).toEqual({ reason: "unavailable", canConnect: false });
  const empty = await request(scope);
  expect(await empty.json()).toEqual({ results: [] });
});
