import { generateKeyPairSync } from "node:crypto";

import {
  getConnectedAccountCredentialStatus,
  getCredentialIssuesForPublishTime,
  refreshConnectedAccountIfNeeded,
  refreshExpiringConnectedAccounts,
} from "@/lib/oauth/credential-health";
import { prisma } from "@/lib/prisma";
import { decryptTokenMetadata, encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import type { ConnectedAccount } from "@/types";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
    connectedAccount: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));

const prismaMock = prisma as unknown as {
  $queryRaw: jest.Mock;
  $transaction: jest.Mock;
  connectedAccount: {
    findMany: jest.Mock;
    findUnique: jest.Mock;
    updateMany: jest.Mock;
  };
};

const now = new Date("2026-07-07T10:00:00.000Z");
const fetchMock = jest.fn();

function account(overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    accessToken: "old-access",
    createdAt: now,
    displayName: "Test Account",
    email: null,
    expiresAt: new Date("2026-07-07T10:01:00.000Z"),
    id: "acct-1",
    platform: "linkedin",
    platformAccountId: "person-1",
    profilePicture: null,
    refreshToken: null,
    scope: null,
    tokenMetadata: null,
    tokenType: "Bearer",
    updatedAt: now,
    userId: "user-1",
    username: "tester",
    ...overrides,
  };
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(now);
  jest.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(async (callback: (client: typeof prismaMock) => unknown) =>
    callback(prismaMock),
  );
  prismaMock.connectedAccount.updateMany.mockResolvedValue({ count: 1 });
  process.env.LINKEDIN_CLIENT_ID = "linkedin-client";
  process.env.LINKEDIN_CLIENT_SECRET = "linkedin-secret";
  process.env.TIKTOK_CLIENT_KEY = "tiktok-client";
  process.env.TIKTOK_CLIENT_SECRET = "tiktok-secret";
});

afterEach(() => {
  jest.useRealTimers();
  delete process.env.LINKEDIN_CLIENT_ID;
  delete process.env.LINKEDIN_CLIENT_SECRET;
  delete process.env.TIKTOK_CLIENT_KEY;
  delete process.env.TIKTOK_CLIENT_SECRET;
});

it.each([false, true])(
  "blocks an unexpired revoked session even with force=%s, without contacting the provider",
  async (force) => {
    const revoked = account({
      platform: "instagram",
      expiresAt: new Date("2026-11-26T05:25:33Z"),
      credentialRefreshBlockedAt: now,
      tokenMetadata: { credentialRejection: { reason: "session_revoked" } },
    });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(revoked));
    const result = await refreshConnectedAccountIfNeeded(revoked, { force });
    expect(result.error).toContain("invalidated this login session");
    expect(result.status.state).toBe("reauth_required");
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it("accepts a new connection that replaced a blocked snapshot while waiting for the credential lock", async () => {
  const revoked = account({ platform: "instagram", credentialRefreshBlockedAt: now });
  const reconnected = account({
    platform: "instagram",
    accessToken: "new-access",
    credentialRefreshBlockedAt: null,
    expiresAt: new Date("2026-11-26T05:25:33Z"),
    updatedAt: new Date(now.getTime() + 1),
  });
  prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(reconnected));
  const result = await refreshConnectedAccountIfNeeded(revoked);
  expect(result.error).toBeUndefined();
  expect(result.account.accessToken).toBe("new-access");
  expect(result.status.state).toBe("healthy");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps an unexpired revoked snapshot blocked if its state cannot be read safely", async () => {
  prismaMock.$transaction.mockRejectedValueOnce(new Error("database unavailable"));
  const result = await refreshConnectedAccountIfNeeded(
    account({
      platform: "instagram",
      expiresAt: new Date("2026-11-26T05:25:33Z"),
      credentialRefreshBlockedAt: now,
    }),
  );
  expect(result.error).toBeDefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(["instagram", "threads"])(
  "permanently blocks %s when a token refresh reports removed authorization",
  async (platform) => {
    const storedAccount = account({ platform });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(storedAccount));
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: 190, error_subcode: 458, message: "Invalid OAuth access token." } }),
        {
          status: 400,
        },
      ),
    );
    const result = await refreshConnectedAccountIfNeeded(storedAccount, { minValidityMs: 5 * 60 * 1000 });
    expect(result.status.state).toBe("reauth_required");
    expect(prismaMock.connectedAccount.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ credentialRefreshBlockedAt: now }) }),
    );
  },
);

describe("rejections from the refresh endpoint", () => {
  beforeEach(() => {
    process.env.PINTEREST_CLIENT_ID = "test-client";
    process.env.PINTEREST_CLIENT_SECRET = "test-secret";
  });

  afterEach(() => {
    delete process.env.PINTEREST_CLIENT_ID;
    delete process.env.PINTEREST_CLIENT_SECRET;
  });

  it.each([
    {
      platform: "instagram",
      status: 400,
      body: {
        error: {
          code: 190,
          message: "Error validating access token: Session key is malformed because of invalid user id.",
        },
      },
    },
    { platform: "pinterest", status: 401, body: { message: "The authorization grant is invalid" } },
    { platform: "pinterest", status: 400, body: { message: "The authorization grant is invalid." } },
    {
      platform: "threads",
      status: 401,
      body: { error: { code: 190, error_subcode: 463, message: "Error validating access token: Session has expired" } },
    },
    {
      platform: "threads",
      status: 400,
      body: { error: { code: 190, error_subcode: 463, message: "Error validating access token: Session has expired" } },
    },
    {
      platform: "threads",
      status: 400,
      body: { error: { code: 190, message: "Error validating access token: Session key is malformed because ..." } },
    },
  ])("stops scheduling rejected $platform credentials ($body)", async ({ platform, status, body }) => {
    const stored = account({ platform, refreshToken: platform === "pinterest" ? "refresh" : null });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(stored));
    fetchMock.mockResolvedValueOnce(Response.json(body, { status }));

    const result = await refreshConnectedAccountIfNeeded(stored, { reason: "background" });
    expect(result.status.action).toBe("reconnect");
    expect(result.account.credentialRefreshBlockedAt).toEqual(now);
    expect(result.account.credentialRefreshRetryAt).toBeNull();
    const persisted = prismaMock.connectedAccount.updateMany.mock.calls[0][0].data;
    expect(decryptTokenMetadata(persisted.tokenMetadata)).toMatchObject({
      lastRefreshFailurePermanent: true,
      lastRefreshErrorStatus: status,
    });
    prismaMock.connectedAccount.findUnique.mockResolvedValue({
      ...encryptConnectedAccountSecrets(stored),
      ...persisted,
    });
    await refreshConnectedAccountIfNeeded(result.account, { force: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { platform: "pinterest", status: 503, body: { message: "The authorization grant is invalid" } },
    { platform: "pinterest", status: 401, body: { message: "Invalid client credentials" } },
    {
      platform: "instagram",
      status: 400,
      body: { error: { code: 190, error_subcode: 463, message: "Error validating access token: Session has expired" } },
    },
    {
      platform: "instagram",
      status: 400,
      body: { error: { code: 190, is_transient: true, message: "Session key is malformed" } },
    },
    { platform: "instagram", status: 503, body: { error: { code: 190, message: "Session key is malformed" } } },
    { platform: "threads", status: 400, body: { error: { code: 190, message: "Try again" } } },
    {
      platform: "threads",
      status: 400,
      body: { error: { code: 190, is_transient: true, message: "Session has expired" } },
    },
    { platform: "threads", status: 429, body: { error: { code: 190, message: "Session has expired" } } },
  ])("keeps ambiguous or transient $platform errors retryable ($body)", async ({ platform, status, body }) => {
    const stored = account({ platform, refreshToken: "refresh" });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(stored));
    fetchMock.mockResolvedValueOnce(Response.json(body, { status }));

    const result = await refreshConnectedAccountIfNeeded(stored, { reason: "background" });
    expect(result.account.credentialRefreshBlockedAt).toBeNull();
    expect(result.account.credentialRefreshRetryAt).toBeInstanceOf(Date);
  });
});

describe("connected account credential health", () => {
  it("uses a Page-linked Instagram token with no recorded expiry without asking the user to reconnect", async () => {
    const linked = account({
      platform: "instagram",
      expiresAt: null,
      tokenMetadata: { instagramLogin: "facebook" },
    });

    const result = await refreshConnectedAccountIfNeeded(linked);

    expect(result).toMatchObject({
      account: linked,
      refreshed: false,
      status: { state: "non_expiring", severity: "ok", action: "none", canRefresh: false },
    });
    expect(result.error).toBeUndefined();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([{ credentialRefreshBlockedAt: now, expiresAt: null }, { expiresAt: new Date(now.getTime() - 1) }])(
    "requires reconnect for blocked or expired Page-linked Instagram credentials (%j)",
    (overrides) => {
      const status = getConnectedAccountCredentialStatus(
        account({ platform: "instagram", tokenMetadata: { instagramLogin: "facebook" }, ...overrides }),
      );
      expect(status).toMatchObject({ state: "reauth_required", severity: "error", action: "reconnect" });
    },
  );

  it.each([
    [400, { error: "invalid_grant" }],
    [200, { error: "invalid_grant" }],
    [200, { access_token: "new-access", expires_in: 7200 }],
  ])("requires TikTok reauthorization after an unusable refresh response (%s, %j)", async (httpStatus, body) => {
    const storedAccount = account({ platform: "tiktok", refreshToken: "old-refresh" });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(storedAccount));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status: httpStatus }));

    const result = await refreshConnectedAccountIfNeeded(storedAccount);

    expect(result.refreshed).toBe(false);
    expect(result.status.action).toBe("reconnect");
    expect(result.error).toContain("Reconnect the TikTok account");
    expect(result.account.accessToken).toBe("old-access");
    expect(result.account.credentialRefreshBlockedAt).toEqual(now);
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(result.account));
    await refreshConnectedAccountIfNeeded(result.account);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("starts no token request once the caller gave up while waiting for the credential lock", async () => {
    const storedAccount = account({ platform: "tiktok", refreshToken: "old-refresh" });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(storedAccount));
    const controller = new AbortController();
    // The credential lock is only granted after the caller's deadline.
    prismaMock.$queryRaw.mockImplementation(async () => {
      controller.abort();
      return [];
    });

    await expect(refreshConnectedAccountIfNeeded(storedAccount, { signal: controller.signal })).rejects.toThrow();

    expect(fetchMock).not.toHaveBeenCalled();
    // Nothing was attempted, so no failure is recorded on the account.
    expect(prismaMock.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("requires TikTok reauthorization when the stored refresh lifetime has elapsed", async () => {
    const storedAccount = account({
      platform: "tiktok",
      refreshToken: "expired-refresh",
      tokenMetadata: { refreshTokenExpiresAt: now.toISOString() },
    });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(storedAccount));

    const result = await refreshConnectedAccountIfNeeded(storedAccount);

    expect(result.status.action).toBe("reconnect");
    expect(result.error).toContain("TikTok refresh token has expired");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("warns when a valid expiring token has no refresh path", () => {
    const status = getConnectedAccountCredentialStatus(
      account({
        expiresAt: new Date("2026-08-01T10:00:00.000Z"),
        platform: "pinterest",
        refreshToken: null,
      }),
    );

    expect(status.state).toBe("refresh_unavailable");
    expect(status.severity).toBe("warning");
    expect(status.action).toBe("reconnect");
  });

  it("shows a valid LinkedIn account as active when no refresh token was issued", () => {
    const status = getConnectedAccountCredentialStatus(
      account({
        expiresAt: new Date("2026-08-01T10:00:00.000Z"),
        platform: "linkedin",
        refreshToken: null,
      }),
    );

    expect(status.state).toBe("healthy");
    expect(status.severity).toBe("ok");
    expect(status.label).toBe("Active");
    expect(status.action).toBe("none");
  });

  it("warns when LinkedIn has a refresh token but client credentials are not configured", () => {
    delete process.env.LINKEDIN_CLIENT_ID;

    const status = getConnectedAccountCredentialStatus(
      account({
        expiresAt: new Date("2026-08-01T10:00:00.000Z"),
        platform: "linkedin",
        refreshToken: "stored-refresh",
      }),
    );

    expect(status.state).toBe("refresh_unavailable");
    expect(status.severity).toBe("warning");
    expect(status.action).toBe("reconnect");
  });

  it.each([
    ["bluesky", "Bluesky token refresh failed (400): Invalid refresh token"],
    ["x", "X token refresh failed (400): Value passed for the token was invalid."],
    [
      "instagram",
      "Instagram token refresh failed (400): The session has been invalidated because the user changed their password.",
    ],
    ["youtube", "YouTube token refresh failed (400): Bad Request"],
  ])("shows historical permanent %s failures as reconnect-required", (platform, lastRefreshError) => {
    const status = getConnectedAccountCredentialStatus(
      account({
        expiresAt: new Date("2026-08-01T10:00:00.000Z"),
        platform,
        refreshToken: "stored-refresh",
        tokenMetadata: {
          lastRefreshError,
          lastRefreshErrorAt: "2026-07-06T10:00:00.000Z",
        },
      }),
    );

    expect(status.state).toBe("reauth_required");
    expect(status.severity).toBe("error");
    expect(status.label).toBe("Reconnect");
    expect(status.action).toBe("reconnect");
  });

  it("requires reconnect when an expired token has no refresh path", () => {
    const status = getConnectedAccountCredentialStatus(
      account({
        expiresAt: new Date("2026-07-07T09:59:00.000Z"),
        refreshToken: null,
      }),
    );

    expect(status.state).toBe("reauth_required");
    expect(status.severity).toBe("error");
  });

  it("refreshes LinkedIn credentials before posting and persists the rotated token", async () => {
    const storedAccount = account({ refreshToken: "old-refresh" });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(storedAccount));
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "new-access",
          expires_in: 3600,
          refresh_token: "new-refresh",
          refresh_token_expires_in: 86_400,
        }),
        { status: 200 },
      ),
    );

    const result = await refreshConnectedAccountIfNeeded(storedAccount, {
      minValidityMs: 5 * 60 * 1000,
      reason: "post",
    });

    expect(result.refreshed).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.account.accessToken).toBe("new-access");
    expect(result.account.refreshToken).toBe("new-refresh");
    expect(result.account.expiresAt?.toISOString()).toBe("2026-07-07T11:00:00.000Z");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://www.linkedin.com/oauth/v2/accessToken");
    expect((init.body as URLSearchParams).get("grant_type")).toBe("refresh_token");
    expect((init.body as URLSearchParams).get("refresh_token")).toBe("old-refresh");
    expect(prismaMock.connectedAccount.updateMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prismaMock.connectedAccount.findUnique.mock.invocationCallOrder[0],
    );
    expect(prismaMock.connectedAccount.findUnique.mock.invocationCallOrder[0]).toBeLessThan(
      fetchMock.mock.invocationCallOrder[0],
    );
  });

  it("fails open when refresh fails but the token is not yet expired", async () => {
    const storedAccount = account({
      expiresAt: new Date("2026-07-07T10:04:00.000Z"),
      refreshToken: "old-refresh",
    });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(storedAccount));
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }));

    const result = await refreshConnectedAccountIfNeeded(
      // Within the 5-minute refresh buffer but not expired yet.
      storedAccount,
      { minValidityMs: 5 * 60 * 1000, reason: "post" },
    );

    expect(result.refreshed).toBe(false);
    expect(result.refreshError).toContain("LinkedIn token refresh failed (503)");
    expect(result.error).toBeUndefined();
    expect(result.account.accessToken).toBe("old-access");
    expect(prismaMock.connectedAccount.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          credentialRefreshBlockedAt: null,
          credentialRefreshRetryAt: new Date("2026-07-07T11:00:00.000Z"),
        }),
      }),
    );
  });

  it("blocks posting when refresh fails and the token is already expired", async () => {
    const storedAccount = account({
      expiresAt: new Date("2026-07-07T09:00:00.000Z"),
      refreshToken: "old-refresh",
    });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(storedAccount));
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));

    const result = await refreshConnectedAccountIfNeeded(storedAccount, {
      minValidityMs: 5 * 60 * 1000,
      reason: "post",
    });

    expect(result.refreshed).toBe(false);
    expect(result.error).toContain("LinkedIn token refresh failed (400): invalid_grant");
    expect(result.refreshError).toBe(result.error);
    expect(result.status.state).toBe("reauth_required");
    expect(result.status.action).toBe("reconnect");
    expect(prismaMock.connectedAccount.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          credentialRefreshBlockedAt: now,
          credentialRefreshRetryAt: null,
        }),
      }),
    );
  });

  it("does not overwrite credentials when a reconnect wins the compare-and-swap", async () => {
    const staleAccount = account({ refreshToken: "old-refresh" });
    const reconnectedAccount = account({
      accessToken: "reconnected-access",
      expiresAt: new Date("2026-07-07T12:00:00.000Z"),
      refreshToken: "reconnected-refresh",
      updatedAt: new Date("2026-07-07T10:00:02.000Z"),
    });
    prismaMock.connectedAccount.findUnique
      .mockResolvedValueOnce(encryptConnectedAccountSecrets(staleAccount))
      .mockResolvedValueOnce(encryptConnectedAccountSecrets(reconnectedAccount));
    prismaMock.connectedAccount.updateMany.mockResolvedValue({ count: 0 });
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ access_token: "stale-session-access", expires_in: 3600, refresh_token: "rotated" }),
        {
          status: 200,
        },
      ),
    );

    const result = await refreshConnectedAccountIfNeeded(staleAccount, {
      minValidityMs: 5 * 60 * 1000,
      reason: "post",
    });

    expect(result.refreshed).toBe(false);
    expect(result.refreshError).toBeUndefined();
    expect(result.account.accessToken).toBe("reconnected-access");
    expect(result.account.refreshToken).toBe("reconnected-refresh");
    expect(prismaMock.connectedAccount.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "acct-1", updatedAt: now } }),
    );
  });

  it("backfills the database block when a historical permanent failure is processed", async () => {
    const storedAccount = account({
      expiresAt: new Date("2026-07-07T09:00:00.000Z"),
      platform: "bluesky",
      refreshToken: "invalid-refresh",
      tokenMetadata: {
        lastRefreshError: "Bluesky token refresh failed (400): Invalid refresh token",
        lastRefreshErrorAt: "2026-07-06T10:00:00.000Z",
      },
    });
    prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(storedAccount));

    const result = await refreshConnectedAccountIfNeeded(storedAccount, {
      minValidityMs: 5 * 60 * 1000,
      reason: "background",
    });

    expect(result.status.state).toBe("reauth_required");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.connectedAccount.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          credentialRefreshBlockedAt: now,
          credentialRefreshRetryAt: null,
        }),
      }),
    );
  });

  it("flags scheduled posts whose account token will expire before publish and cannot refresh", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      encryptConnectedAccountSecrets(
        account({
          expiresAt: new Date("2026-07-07T10:10:00.000Z"),
          refreshToken: null,
        }),
      ),
    ]);

    const issues = await getCredentialIssuesForPublishTime({
      accountIds: ["acct-1"],
      publishAt: new Date("2026-07-07T10:15:00.000Z"),
      userId: "user-1",
    });

    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain("access token expires before the publish time");
  });

  it("prevents scheduling with credentials a provider permanently rejected", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      encryptConnectedAccountSecrets(
        account({
          credentialRefreshBlockedAt: now,
          expiresAt: new Date("2026-07-08T10:00:00.000Z"),
          refreshToken: "invalid-refresh-token",
        }),
      ),
    ]);

    const issues = await getCredentialIssuesForPublishTime({
      accountIds: ["acct-1"],
      publishAt: new Date("2026-07-07T10:15:00.000Z"),
      userId: "user-1",
    });

    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain("rejected the stored credentials");
  });

  it("prevents scheduling with a historical permanent refresh failure", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      encryptConnectedAccountSecrets(
        account({
          expiresAt: new Date("2026-07-08T10:00:00.000Z"),
          platform: "x",
          refreshToken: "invalid-refresh-token",
          tokenMetadata: {
            lastRefreshError: "X token refresh failed (400): Value passed for the token was invalid.",
            lastRefreshErrorAt: "2026-07-06T10:00:00.000Z",
          },
        }),
      ),
    ]);

    const issues = await getCredentialIssuesForPublishTime({
      accountIds: ["acct-1"],
      publishAt: new Date("2026-07-07T10:15:00.000Z"),
      userId: "user-1",
    });

    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain("rejected the stored credentials");
  });
});

describe("refreshExpiringConnectedAccounts", () => {
  it("only sweeps accounts whose access token expires within the short sweep window", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([]);

    await refreshExpiringConnectedAccounts();

    const query = prismaMock.connectedAccount.findMany.mock.calls[0][0];
    expect(query.where.expiresAt.lte).toEqual(new Date("2026-07-07T10:30:00.000Z"));
    expect(query.where.credentialRefreshBlockedAt).toBeNull();
    expect(query.where.OR).toEqual([{ credentialRefreshRetryAt: null }, { credentialRefreshRetryAt: { lte: now } }]);
  });

  it("refreshes an account expiring within the window and persists it", async () => {
    const storedAccount = encryptConnectedAccountSecrets(
      account({
        expiresAt: new Date("2026-07-07T10:10:00.000Z"),
        refreshToken: "old-refresh",
      }),
    );
    prismaMock.connectedAccount.findMany.mockResolvedValue([storedAccount]);
    prismaMock.connectedAccount.findUnique.mockResolvedValue(storedAccount);
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ access_token: "new-access", expires_in: 3600, refresh_token: "new-refresh" }), {
        status: 200,
      }),
    );

    const result = await refreshExpiringConnectedAccounts();

    expect(result).toMatchObject({ checked: 1, failed: 0, refreshed: 1, skipped: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(prismaMock.connectedAccount.updateMany).toHaveBeenCalledTimes(1);
  });

  it("does not re-refresh an account whose token was already refreshed", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      encryptConnectedAccountSecrets(
        account({
          // Fresh token: outside minValidity, so refresh must be skipped even
          // though the row matched the sweep query.
          expiresAt: new Date("2026-07-07T11:30:00.000Z"),
          refreshToken: "current-refresh",
        }),
      ),
    ]);
    prismaMock.connectedAccount.findUnique.mockResolvedValue(null);

    const result = await refreshExpiringConnectedAccounts();

    expect(result).toMatchObject({ checked: 1, failed: 0, refreshed: 0, skipped: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("retains the accepted Bluesky token nonce when success omits a replacement", async () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { x, y, d } = privateKey.export({ format: "jwk" });
    if (!x || !y || !d) throw new Error("Expected P-256 key coordinates");
    const publicJwk = { kty: "EC", crv: "P-256", x, y };
    const connection = account({
      platform: "bluesky",
      refreshToken: "refresh",
      tokenMetadata: {
        clientId: "test-client",
        tokenUrl: "https://bsky.social/oauth/token",
        dpopPrivateJwk: { ...publicJwk, d },
        dpopPublicJwk: publicJwk,
      },
    });
    prismaMock.connectedAccount.findUnique.mockResolvedValueOnce(encryptConnectedAccountSecrets(connection));
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "use_dpop_nonce" }, { status: 400, headers: { "DPoP-Nonce": "accepted" } }),
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }),
    );
    const result = await refreshConnectedAccountIfNeeded(connection, { force: true });
    expect(result.error).toBeUndefined();
    expect(result.account.tokenMetadata).toMatchObject({ tokenDpopNonce: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not rotate a Bluesky refresh token thirty minutes before access-token expiry", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      encryptConnectedAccountSecrets(
        account({
          expiresAt: new Date("2026-07-07T10:20:00.000Z"),
          platform: "bluesky",
          refreshToken: "current-refresh",
          tokenMetadata: {
            clientId: "https://simplepost.social/oauth/client-metadata.json",
            tokenUrl: "https://bsky.social/oauth/token",
          },
        }),
      ),
    ]);

    const result = await refreshExpiringConnectedAccounts();

    expect(result).toMatchObject({ checked: 1, failed: 0, refreshed: 0, skipped: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("skips broken accounts that are still in their retry cooldown", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      encryptConnectedAccountSecrets(
        account({
          expiresAt: new Date("2026-07-07T09:00:00.000Z"),
          refreshToken: "old-refresh",
          tokenMetadata: {
            lastRefreshError: "LinkedIn token refresh failed (400): invalid_grant",
            lastRefreshErrorAt: "2026-07-07T09:55:00.000Z",
          },
        }),
      ),
    ]);

    const result = await refreshExpiringConnectedAccounts();

    expect(result).toMatchObject({ checked: 1, failed: 0, refreshed: 0, skipped: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("counts refresh failures without throwing", async () => {
    const storedAccount = encryptConnectedAccountSecrets(
      account({
        expiresAt: new Date("2026-07-07T09:00:00.000Z"),
        refreshToken: "old-refresh",
      }),
    );
    prismaMock.connectedAccount.findMany.mockResolvedValue([storedAccount]);
    prismaMock.connectedAccount.findUnique.mockResolvedValue(storedAccount);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));

    const result = await refreshExpiringConnectedAccounts();

    expect(result).toMatchObject({ checked: 1, failed: 1, refreshed: 0, skipped: 0 });
    expect(result.failures[0].message).toContain("LinkedIn token refresh failed (400)");
  });
});

it("blocks future background attempts for an expired LinkedIn token without refresh credentials", async () => {
  const stored = account({ expiresAt: new Date(now.getTime() - 1000), refreshToken: null });
  prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(stored));
  const result = await refreshConnectedAccountIfNeeded(stored, { reason: "background", now });
  expect(result.status.action).toBe("reconnect");
  expect(result.account.credentialRefreshBlockedAt).toEqual(now);
  expect(fetchMock).not.toHaveBeenCalled();
  prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(result.account));
  prismaMock.connectedAccount.updateMany.mockClear();
  await refreshConnectedAccountIfNeeded(result.account, {
    reason: "background",
    now: new Date(now.getTime() + 3_600_000),
  });
  expect(prismaMock.connectedAccount.updateMany).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("does not permanently block a still-valid LinkedIn access token without a refresh token", async () => {
  const stored = account({ refreshToken: null });
  prismaMock.connectedAccount.findUnique.mockResolvedValue(encryptConnectedAccountSecrets(stored));
  const result = await refreshConnectedAccountIfNeeded(stored, { reason: "background", now });
  expect(result.error).toBeUndefined();
  expect(result.account.credentialRefreshBlockedAt).toBeNull();
});
