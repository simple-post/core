import { INSTAGRAM_FACEBOOK_SCOPES } from "@/lib/accounts/instagram-facebook";
import { handleInstagramFacebookCallback } from "@/lib/oauth/callbacks/instagram-facebook";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/accounts/instagram-facebook-config", () => ({
  allowsNewInstagramFacebookConnections: () => true,
}));
const mockEngagement = jest.fn(async (..._args: unknown[]) => false);
jest.mock("@/lib/engagement", () => ({ hasEngagement: (...args: unknown[]) => mockEngagement(...args) }));
jest.mock("@/lib/oauth/config", () => ({
  getPlatformOAuthConfig: () => ({ clientId: "fixture-app", clientSecret: "fixture-secret" }),
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findFirst: jest.fn() },
    pendingOAuthConnection: { create: jest.fn() },
  },
}));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  ...jest.requireActual("@/lib/security/connected-account-secrets"),
  encryptConnectedAccountSecrets: ({ accessToken }: { accessToken: string }) => ({
    accessToken: `encrypted:${accessToken}`,
  }),
}));

const context = { userId: "fixture-user", baseURL: "https://simplepost.example", accessToken: "fixture-token" };
const permissions = INSTAGRAM_FACEBOOK_SCOPES.map((permission) => ({ status: "granted", permission }));

beforeEach(() => jest.resetAllMocks());
afterEach(() => jest.restoreAllMocks());

it("offers only publishable Page-linked profiles and stores encrypted Page tokens", async () => {
  const fetchMock = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ access_token: "fixture-long-lived" }))
    .mockResolvedValueOnce(Response.json({ data: permissions }))
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            access_token: "page-token",
            tasks: ["CREATE_CONTENT"],
            instagram_business_account: { id: "123", username: "creator" },
          },
          { access_token: "moderator-token", tasks: ["MODERATE"], instagram_business_account: { id: "234" } },
          { access_token: "unlinked-token", tasks: ["MANAGE"] },
        ],
      }),
    );
  jest.mocked(prisma.pendingOAuthConnection.create).mockResolvedValue({ id: "pending" } as never);

  const response = await handleInstagramFacebookCallback(context);
  expect(response.headers.get("location")).toBe(
    "https://simplepost.example/accounts/connect/instagram?pendingId=pending",
  );
  expect(fetchMock.mock.calls[2][1]?.headers).toEqual({ Authorization: "Bearer fixture-long-lived" });
  expect(prisma.pendingOAuthConnection.create).toHaveBeenCalledWith({
    data: expect.objectContaining({
      platform: "instagram",
      data: expect.objectContaining({
        instagramViaFacebook: true,
        accounts: [{ id: "123", username: "creator", accessToken: "encrypted:page-token" }],
      }),
    }),
  });
});

it("does not offer an account if the Facebook grant omitted Instagram publishing", async () => {
  const fetchMock = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ access_token: "fixture-long-lived" }))
    .mockResolvedValueOnce(
      Response.json({ data: permissions.filter(({ permission }) => permission !== "instagram_content_publish") }),
    );

  const response = await handleInstagramFacebookCallback(context);
  expect(response.headers.get("location")).toContain("instagramFacebook=permissions");
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(prisma.pendingOAuthConnection.create).not.toHaveBeenCalled();
});

it("rejects a reconnect when Facebook granted a different Instagram account", async () => {
  jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ access_token: "fixture-long-lived" }))
    .mockResolvedValueOnce(Response.json({ data: permissions }))
    .mockResolvedValueOnce(
      Response.json({
        data: [{ access_token: "page-token", tasks: ["MANAGE"], instagram_business_account: { id: "123" } }],
      }),
    );
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({ platformAccountId: "456" } as never);

  await expect(handleInstagramFacebookCallback({ ...context, reconnectAccountId: "stored" })).rejects.toMatchObject({
    code: "reconnect_account_mismatch",
  });
  expect(prisma.pendingOAuthConnection.create).not.toHaveBeenCalled();
});

it.each([true, false])("keeps the new grants only with advanced engagement (%s)", async (engaged) => {
  mockEngagement.mockResolvedValue(engaged);
  jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ access_token: "fixture-long-lived" }))
    .mockResolvedValueOnce(
      Response.json({ data: [...permissions, { status: "granted", permission: "instagram_manage_comments" }] }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: [{ access_token: "page-token", tasks: ["MANAGE"], instagram_business_account: { id: "123" } }],
      }),
    );
  jest.mocked(prisma.pendingOAuthConnection.create).mockResolvedValue({ id: "pending" } as never);
  await handleInstagramFacebookCallback(context);
  const { data } = jest.mocked(prisma.pendingOAuthConnection.create).mock.calls[0][0];
  expect((data.data as { scope: string }).scope.includes("instagram_manage_comments")).toBe(engaged);
});

it.each([true, false])("retains encrypted inventory access only on explicit owner opt-in (%s)", async (optIn) => {
  jest
    .mocked(prisma.connectedAccount.findFirst)
    .mockResolvedValue({ platformAccountId: "123", tokenMetadata: { instagramLogin: "facebook" } } as never);
  jest.mocked(prisma.pendingOAuthConnection.create).mockResolvedValue({ id: "pending" } as never);
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ access_token: "user-token" }))
    .mockResolvedValueOnce(
      Response.json({ data: [...permissions, { status: "granted", permission: "catalog_management" }] }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            id: "789",
            business: { id: "321" },
            access_token: "page-token",
            tasks: ["MANAGE"],
            instagram_business_account: { id: "123" },
          },
        ],
      }),
    );
  await handleInstagramFacebookCallback({
    ...context,
    reconnectAccountId: "stored",
    ...(optIn && { instagramInventory: true as const }),
  });
  const data = jest.mocked(prisma.pendingOAuthConnection.create).mock.calls[0][0].data.data as {
    accounts: { inventory?: unknown; accessToken: string }[];
    scope: string;
  };
  expect(data.accounts[0].accessToken).toBe("encrypted:page-token");
  expect(data.scope.includes("catalog_management")).toBe(optIn);
  expect(data.accounts[0].inventory).toEqual(
    optIn ? { pageId: "789", businessId: "321", encryptedToken: "encrypted:user-token" } : undefined,
  );
  expect(new URL(String(fetcher.mock.calls[2][0])).searchParams.get("fields")?.includes("business{id}")).toBe(optIn);
});
