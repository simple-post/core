import { NextRequest } from "next/server";

import { GET, POST } from "@/app/api/connect/pending/[id]/route";
import { INSTAGRAM_FACEBOOK_SCOPES } from "@/lib/accounts/instagram-facebook";
import { requireAuth } from "@/lib/middleware/auth";
import { handleInstagramFacebookCallback } from "@/lib/oauth/callbacks/instagram-facebook";
import { prisma } from "@/lib/prisma";
import {
  decryptConnectedAccountSecrets,
  encryptConnectedAccountSecrets,
} from "@/lib/security/connected-account-secrets";
import { validatePostForResolvedAccounts } from "@/lib/validation/post-validation";
import { requireWorkspaceDestinations } from "@/lib/workspaces/connections";

let mockAllowNewFacebookConnections = true;

jest.mock("@/lib/accounts/instagram-facebook", () => ({
  ...jest.requireActual("@/lib/accounts/instagram-facebook"),
  get INSTAGRAM_FACEBOOK_ENABLED() {
    return mockAllowNewFacebookConnections;
  },
}));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: () => "test" }));
jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));

const userId = "instagram-switch-review";
const accountId = "instagram-switch-account";
const postId = "instagram-switch-scheduled";
const scheduledFor = new Date(Date.now() + 86_400_000);
const originalFetch = global.fetch;
const originalSelfHosted = process.env.SELF_HOSTED;
const fetchMock = jest.fn();
const context = {
  userId,
  baseURL: "https://simplepost.example",
  accessToken: "facebook-code-access",
  reconnectAccountId: accountId,
};

function authorizePage(linkedId: string, directIds?: { id: string; user_id: string }) {
  fetchMock
    .mockResolvedValueOnce(Response.json({ access_token: "facebook-long-lived-token" }))
    .mockResolvedValueOnce(
      Response.json({ data: INSTAGRAM_FACEBOOK_SCOPES.map((permission) => ({ status: "granted", permission })) }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            access_token: "new-page-token",
            tasks: ["CREATE_CONTENT"],
            instagram_business_account: { id: linkedId, username: "test-profile" },
          },
        ],
      }),
    )
    .mockResolvedValueOnce(Response.json(directIds ?? { id: "123", user_id: linkedId }));
}

async function beginSwitch(workspaceId?: string) {
  const response = await handleInstagramFacebookCallback({ ...context, workspaceId });
  const pendingId = new URL(response.headers.get("location")!).searchParams.get("pendingId")!;
  return {
    params: { params: Promise.resolve({ id: pendingId }) },
    url: `${context.baseURL}/api/connect/pending/${pendingId}`,
  };
}

beforeEach(async () => {
  process.env.SELF_HOSTED = "true";
  mockAllowNewFacebookConnections = true;
  fetchMock.mockReset();
  global.fetch = fetchMock;
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: userId } } as never);
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.user.create({
    data: { id: userId, name: "Instagram review", email: "instagram-switch@example.invalid" },
  });
  await prisma.connectedAccount.create({
    data: {
      id: accountId,
      userId,
      platform: "instagram",
      platformAccountId: "123",
      username: "test-profile",
      scope: "instagram_business_content_publish",
      expiresAt: scheduledFor,
      ...encryptConnectedAccountSecrets({ accessToken: "old-direct-token" }),
    },
  });
  await prisma.post.create({
    data: {
      id: postId,
      userId,
      message: "Already scheduled",
      scheduledFor,
      status: "scheduled",
      accounts: { connect: { id: accountId } },
      accountOptions: { [accountId]: { placement: "story" } },
    },
  });
});

afterAll(async () => {
  global.fetch = originalFetch;
  if (originalSelfHosted === undefined) delete process.env.SELF_HOSTED;
  else process.env.SELF_HOSTED = originalSelfHosted;
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

it.each(["123", "456"])("switches the existing connection in place with Facebook profile ID %s", async (linkedId) => {
  authorizePage(linkedId);
  const { url, params } = await beginSwitch();
  expect(fetchMock).toHaveBeenCalledTimes(linkedId === "123" ? 3 : 4);
  if (linkedId !== "123") {
    expect(fetchMock.mock.calls[3][0]).toMatch(/^https:\/\/graph\.instagram\.com\/me\?/);
    expect(fetchMock.mock.calls[3][1].headers).toEqual({ Authorization: "Bearer old-direct-token" });
  }
  const picker = await GET(new NextRequest(url), params);
  expect(picker.status).toBe(200);
  expect(await picker.json()).toMatchObject({
    accounts: [{ id: linkedId, username: "test-profile" }],
    scheduledPostCount: 1,
  });
  const before = await prisma.connectedAccount.findUniqueOrThrow({ where: { id: accountId } });
  expect(decryptConnectedAccountSecrets(before).accessToken).toBe("old-direct-token");

  const response = await POST(
    new NextRequest(url, { method: "POST", body: JSON.stringify({ selectedAccountIds: [linkedId] }) }),
    params,
  );
  expect(response.status).toBe(200);
  const accounts = await prisma.connectedAccount.findMany({ where: { userId } });
  expect(accounts.map((account) => account.id)).toEqual([accountId]);
  expect(decryptConnectedAccountSecrets(accounts[0])).toMatchObject({
    platformAccountId: linkedId,
    accessToken: "new-page-token",
    expiresAt: null,
    tokenMetadata: { instagramLogin: "facebook" },
  });
  const scheduled = await prisma.post.findUniqueOrThrow({
    where: { id: postId },
    include: { accounts: { select: { id: true } } },
  });
  expect(scheduled).toMatchObject({
    accounts: [{ id: accountId }],
    scheduledFor,
    status: "scheduled",
    accountOptions: { [accountId]: { placement: "story" } },
  });
});

it("rejects a matching username without a verified Instagram profile ID", async () => {
  authorizePage("456", { id: "123", user_id: "789" });
  await expect(beginSwitch()).rejects.toMatchObject({ code: "reconnect_account_mismatch" });
  const stored = await prisma.connectedAccount.findUniqueOrThrow({ where: { id: accountId } });
  expect(decryptConnectedAccountSecrets(stored).accessToken).toBe("old-direct-token");
  const pendingCount = await prisma.pendingOAuthConnection.count({ where: { userId } });
  expect(pendingCount).toBe(0);
});

it("keeps the scheduled destination when a separate connection already uses the verified Facebook ID", async () => {
  await prisma.connectedAccount.create({
    data: {
      id: "instagram-switch-duplicate",
      userId,
      platform: "instagram",
      platformAccountId: "456",
      ...encryptConnectedAccountSecrets({
        accessToken: "separate-token",
        tokenMetadata: { instagramLogin: "facebook" },
      }),
    },
  });
  authorizePage("456");
  const { url, params } = await beginSwitch();
  const response = await POST(
    new NextRequest(url, { method: "POST", body: JSON.stringify({ selectedAccountIds: ["456"] }) }),
    params,
  );
  expect(response.status).toBe(409);
  const post = await prisma.post.findUniqueOrThrow({
    where: { id: postId },
    include: {
      accounts: {
        select: { id: true, platformAccountId: true, accessToken: true, refreshToken: true, tokenMetadata: true },
      },
    },
  });
  expect(post.accounts.map((account) => decryptConnectedAccountSecrets(account))).toMatchObject([
    { id: accountId, platformAccountId: "123", accessToken: "old-direct-token" },
  ]);
});

it("cannot complete a pending new switch once the rollout is disabled", async () => {
  authorizePage("123");
  const { url, params } = await beginSwitch();
  mockAllowNewFacebookConnections = false;
  const picker = await GET(new NextRequest(url), params);
  const response = await POST(
    new NextRequest(url, { method: "POST", body: JSON.stringify({ selectedAccountIds: ["123"] }) }),
    params,
  );
  expect(picker.status).toBe(400);
  expect(response.status).toBe(400);
  await expect(beginSwitch()).rejects.toMatchObject({ code: "invalid_state" });
  const account = await prisma.connectedAccount.findUniqueOrThrow({ where: { id: accountId } });
  expect(decryptConnectedAccountSecrets(account).accessToken).toBe("old-direct-token");
});

it("keeps the approved workspace destination and scheduled label valid after disabling new connections", async () => {
  const workspace = await prisma.teamWorkspace.create({
    data: {
      name: "Instagram review",
      icon: "I",
      description: "",
      creatorId: userId,
      members: { create: { userId, role: "Admin", approver: true } },
    },
  });
  await prisma.userFeature.create({ data: { userId, feature: "TEAM_WORKSPACES" } });
  await prisma.connectedAccount.update({ where: { id: accountId }, data: { workspaceId: workspace.id } });
  const variant = {
    accountId,
    platform: "instagram" as const,
    caption: "Approved caption",
    destination: { platformAccountId: "123", label: "@test-profile" },
    fileIds: [],
    options: {},
  };
  const snapshot = { title: "Approved Reel", plannedAt: scheduledFor.toISOString(), variants: [variant] };

  const confirm = async () => {
    authorizePage("456");
    const { url, params } = await beginSwitch(workspace.id);
    const picker = await GET(new NextRequest(url), params);
    expect(picker.status).toBe(200);
    const response = await POST(
      new NextRequest(url, { method: "POST", body: JSON.stringify({ selectedAccountIds: ["456"] }) }),
      params,
    );
    expect(response.status).toBe(200);
  };
  await confirm();
  mockAllowNewFacebookConnections = false;
  await confirm();

  const stored = await prisma.connectedAccount.findUniqueOrThrow({ where: { id: accountId } });
  const account = decryptConnectedAccountSecrets(stored);
  expect(account.tokenMetadata).toMatchObject({ instagramLogin: "facebook", verifiedInstagramProfileIds: ["123"] });
  await expect(requireWorkspaceDestinations(prisma, workspace.id, userId, snapshot)).resolves.toEqual([
    { accountId, variant },
  ]);
  await expect(
    requireWorkspaceDestinations(prisma, workspace.id, userId, {
      ...snapshot,
      variants: [{ ...variant, destination: { ...variant.destination, platformAccountId: "789" } }],
    }),
  ).rejects.toMatchObject({ statusCode: 409 });

  const validation = validatePostForResolvedAccounts({
    accounts: [account],
    message: "Paid partnership",
    media: [{ id: "reel", type: "video", url: "https://example.invalid/reel.mp4", filename: "reel.mp4", size: 1024 }],
    accountOptions: { [accountId]: { paidPartnership: true } },
  });
  expect(validation.summary.errors).toEqual([]);
});
