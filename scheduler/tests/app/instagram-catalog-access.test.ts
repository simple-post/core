import { NextRequest } from "next/server";

import { GET } from "@/app/api/v1/accounts/[id]/instagram-search/route";
import { prisma } from "@/lib/prisma";
import { workspaceConnections } from "@/lib/workspaces/connections";

jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: async () => ({ user: { id: "actor" } }) }));
jest.mock("@/lib/features", () => ({ requireInstagramAdvanced: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: jest.fn() } } }));
jest.mock("@/lib/workspaces/connections", () => ({ workspaceConnections: jest.fn() }));
jest.mock("@/lib/security/connected-account-secrets", () => ({ decryptConnectedAccountSecrets: (a: unknown) => a }));

function request(scope: string, canConnect = true, kind = "catalog", canManage = false, inventory = false) {
  jest
    .mocked(workspaceConnections)
    .mockResolvedValue({ canConnect, canEdit: true, canManage, workspaceId: "team", userId: "owner" });
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({
    platformAccountId: "123",
    userId: "owner",
    workspaceId: "team",
    scope,
    tokenMetadata: {
      instagramLogin: "facebook",
      ...(inventory && { inventory: { pageId: "789", businessId: "321", encryptedToken: "user-credential" } }),
    },
    accessToken: "sensitive",
  } as never);
  return GET(new NextRequest("https://example.test/api/v1/accounts/ig/instagram-search?kind=" + kind), {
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
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  const scope = "instagram_basic instagram_shopping_tag_products";
  const forbidden = await request(scope);
  expect(await forbidden.json()).toMatchObject({ reason: "permission", canConnect: true });
  const outage = await request(scope);
  expect(await outage.json()).toEqual({ reason: "unavailable", canConnect: false });
  const empty = await request(scope);
  expect(await empty.json()).toEqual({ results: [] });
});

it.each([
  ["123", false, true],
  ["123", true, false],
  ["123", undefined, false],
  ["456", false, false],
])(
  "explains an empty list only for explicit ineligibility on the connected profile %s %s",
  async (id, eligible, warn) => {
    const fetcher = jest
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(Response.json({ id, shopping_product_tag_eligibility: eligible }));
    const response = await request("instagram_shopping_tag_products");
    expect(await response.json()).toEqual({ results: [], ...(warn && { taggingUnavailable: true }) });
    expect(String(fetcher.mock.calls[1][0])).toContain("/123?fields=id,shopping_product_tag_eligibility");
  },
);

it("keeps inventory owner-only and requires a distinct grant before reading Page stock", async () => {
  const fetcher = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      Response.json({ id: "789", business: { id: "321" }, instagram_business_account: { id: "123" } }),
    )
    .mockResolvedValueOnce(Response.json({ data: [] }));
  const denied = await request("catalog_management", true, "inventory");
  expect(denied.status).toBe(403);
  const missing = await request("instagram_shopping_tag_products", true, "inventory", true);
  expect(missing.status).toBe(403);
  expect(await missing.json()).toMatchObject({ reason: "permission" });
  expect(fetcher).not.toHaveBeenCalled();
  const legacy = await request("catalog_management", true, "inventory", true);
  expect(legacy.status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
  const allowed = await request("catalog_management", true, "inventory", true, true);
  expect(await allowed.json()).toEqual({ results: [] });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1][1]?.headers).toEqual({ Authorization: "Bearer user-credential" });
});
