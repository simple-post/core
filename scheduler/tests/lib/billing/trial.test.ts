import { Prisma } from "@prisma/client";

import {
  calculateTrialEnd,
  ensureTrialStarted,
  getTrialDaysRemaining,
  getChargedTrialAccounts,
  getTrialPlatformUsage,
} from "@/lib/billing/trial";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    freeTrial: { create: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() },
    post: { findMany: jest.fn() },
  },
}));

const mockPrisma = prisma as unknown as {
  user: { findUnique: jest.Mock };
  freeTrial: { create: jest.Mock; findUnique: jest.Mock; updateMany: jest.Mock };
  post: { findMany: jest.Mock };
};

const NOW = new Date("2026-07-25T12:00:00.000Z");

function trialRow(overrides: Partial<{ startsAt: Date; expiresAt: Date }> = {}) {
  return {
    id: "trial-1",
    userId: "user-1",
    bonusPostsPerPlatform: 0,
    startsAt: new Date("2026-07-20T12:00:00.000Z"),
    expiresAt: new Date("2026-07-27T12:00:00.000Z"),
    createdAt: new Date("2026-07-20T12:00:00.000Z"),
    updatedAt: new Date("2026-07-20T12:00:00.000Z"),
    ...overrides,
  };
}

describe("ensureTrialStarted", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.SELF_HOSTED;
  });

  it("creates a 7-day trial for a user with no access at all", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      freeTrial: null,
      subscription: null,
      complimentaryAccess: null,
    });
    const created = trialRow({ startsAt: NOW, expiresAt: calculateTrialEnd(NOW) });
    mockPrisma.freeTrial.create.mockResolvedValue(created);

    await expect(ensureTrialStarted("user-1", NOW)).resolves.toBe(created);
    expect(mockPrisma.freeTrial.create).toHaveBeenCalledWith({
      data: { userId: "user-1", startsAt: NOW, expiresAt: new Date("2026-08-01T12:00:00.000Z") },
    });
  });

  it("creates a 30-day trial for a new account with the preview offer", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      freeTrial: null,
      subscription: null,
      complimentaryAccess: null,
      acquisition: JSON.stringify({ trialOffer: "preview_30d_v1" }),
    });
    mockPrisma.freeTrial.create.mockResolvedValue(trialRow());
    await ensureTrialStarted("user-1", NOW);
    expect(mockPrisma.freeTrial.create).toHaveBeenCalledWith({
      data: { userId: "user-1", startsAt: NOW, expiresAt: new Date("2026-08-24T12:00:00.000Z") },
    });
  });

  it("falls back to the standard trial for malformed attribution", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      freeTrial: null,
      subscription: null,
      complimentaryAccess: null,
      acquisition: "{invalid",
    });
    mockPrisma.freeTrial.create.mockResolvedValue(trialRow());
    await ensureTrialStarted("user-1", NOW);
    expect(mockPrisma.freeTrial.create).toHaveBeenCalledWith({
      data: { userId: "user-1", startsAt: NOW, expiresAt: calculateTrialEnd(NOW) },
    });
  });

  it("leaves expired trials alone outside the launch offer", async () => {
    const expired = trialRow({
      startsAt: new Date("2026-01-01T00:00:00.000Z"),
      expiresAt: new Date("2026-01-08T00:00:00.000Z"),
    });
    mockPrisma.user.findUnique.mockResolvedValue({
      freeTrial: expired,
      subscription: null,
      complimentaryAccess: null,
    });

    await expect(ensureTrialStarted("user-1", NOW)).resolves.toBe(expired);
    expect(mockPrisma.freeTrial.create).not.toHaveBeenCalled();
  });

  describe("year-end return offer", () => {
    const expired = trialRow();
    const eligible = { freeTrial: expired, subscription: null, complimentaryAccess: null };
    const lastLogin = new Date("2026-12-31T23:59:59.999Z");

    it("reopens the same trial for 30 days and never extends it on another visit", async () => {
      const updated = trialRow({ startsAt: lastLogin, expiresAt: new Date("2027-01-30T23:59:59.999Z") });
      mockPrisma.user.findUnique
        .mockResolvedValueOnce(eligible)
        .mockResolvedValueOnce({ ...eligible, freeTrial: updated });
      mockPrisma.freeTrial.findUnique.mockResolvedValue(updated);
      await expect(ensureTrialStarted("user-1", lastLogin)).resolves.toBe(updated);
      expect(mockPrisma.freeTrial.updateMany).toHaveBeenCalledWith({
        where: {
          id: expired.id,
          userId: "user-1",
          expiresAt: expired.expiresAt,
          user: {
            emailVerified: true,
            subscription: null,
            complimentaryAccess: null,
            firstPayment: null,
            deletionRequest: null,
          },
        },
        data: { startsAt: lastLogin, expiresAt: updated.expiresAt },
      });
      await expect(ensureTrialStarted("user-1", lastLogin)).resolves.toBe(updated);
      expect(mockPrisma.freeTrial.updateMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.freeTrial.create).not.toHaveBeenCalled();
    });

    it("reads the winning trial when another sign-in claimed it first", async () => {
      const start = new Date("2026-12-25T23:00:00Z");
      const winner = trialRow({ startsAt: start, expiresAt: calculateTrialEnd(start, 30) });
      mockPrisma.user.findUnique.mockResolvedValue(eligible);
      mockPrisma.freeTrial.updateMany.mockResolvedValueOnce({ count: 0 });
      mockPrisma.freeTrial.findUnique.mockResolvedValueOnce(winner);
      await expect(ensureTrialStarted("user-1", start)).resolves.toBe(winner);
      expect(mockPrisma.freeTrial.updateMany).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["before launch", new Date("2026-12-25T22:59:59Z"), eligible],
      ["after the deadline", new Date("2027-01-01T00:00:00Z"), eligible],
      ["subscribed or canceled", lastLogin, { ...eligible, subscription: { id: "sub" } }],
      ["complimentary", lastLogin, { ...eligible, complimentaryAccess: { id: "grant" } }],
      [
        "still active at launch",
        lastLogin,
        { ...eligible, freeTrial: trialRow({ expiresAt: new Date("2026-12-27T00:00:00Z") }) },
      ],
    ] as const)("skips an account that is %s", async (_, now, user) => {
      mockPrisma.user.findUnique.mockResolvedValue(user);
      await expect(ensureTrialStarted("user-1", now)).resolves.toBe(user.freeTrial);
      expect(mockPrisma.freeTrial.updateMany).not.toHaveBeenCalled();
    });
  });

  it("skips users who already pay", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      freeTrial: null,
      subscription: { id: "sub-1" },
      complimentaryAccess: null,
    });

    await expect(ensureTrialStarted("user-1", NOW)).resolves.toBeNull();
    expect(mockPrisma.freeTrial.create).not.toHaveBeenCalled();
  });

  it("skips users holding a complimentary grant", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      freeTrial: null,
      subscription: null,
      complimentaryAccess: { id: "comp-1" },
    });

    await expect(ensureTrialStarted("user-1", NOW)).resolves.toBeNull();
    expect(mockPrisma.freeTrial.create).not.toHaveBeenCalled();
  });

  it("does not hand a churned customer a fresh trial", async () => {
    // The subscription row survives cancellation, which is what marks this
    // user as someone who has already had paid access.
    mockPrisma.user.findUnique.mockResolvedValue({
      freeTrial: null,
      subscription: { id: "sub-1" },
      complimentaryAccess: null,
    });

    await expect(ensureTrialStarted("user-1", NOW)).resolves.toBeNull();
    expect(mockPrisma.freeTrial.create).not.toHaveBeenCalled();
  });

  it("does not hand a trial to someone whose complimentary grant expired", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      freeTrial: null,
      subscription: null,
      complimentaryAccess: { id: "comp-1" },
    });

    await expect(ensureTrialStarted("user-1", NOW)).resolves.toBeNull();
    expect(mockPrisma.freeTrial.create).not.toHaveBeenCalled();
  });

  it("returns the winner's row when two concurrent calls race", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      freeTrial: null,
      subscription: null,
      complimentaryAccess: null,
    });
    const winner = trialRow();
    mockPrisma.freeTrial.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "6.16.3",
      }),
    );
    mockPrisma.freeTrial.findUnique.mockResolvedValue(winner);

    await expect(ensureTrialStarted("user-1", NOW)).resolves.toBe(winner);
  });

  it("does nothing in self-hosted mode", async () => {
    process.env.SELF_HOSTED = "true";

    await expect(ensureTrialStarted("user-1", NOW)).resolves.toBeNull();
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("getTrialPlatformUsage", () => {
  beforeEach(() => jest.clearAllMocks());

  it("charges one slot per account publish", async () => {
    mockPrisma.post.findMany.mockResolvedValue([
      { accounts: [{ platform: "x" }, { platform: "x" }, { platform: "bluesky" }] },
      { accounts: [{ platform: "x" }] },
    ]);

    await expect(getTrialPlatformUsage("user-1", trialRow())).resolves.toEqual({ x: 3, bluesky: 1 });
  });

  it("counts legacy twitter accounts against the X allowance", async () => {
    mockPrisma.post.findMany.mockResolvedValue([
      { accounts: [{ platform: "twitter" }] },
      { accounts: [{ platform: "X" }] },
    ]);

    await expect(getTrialPlatformUsage("user-1", trialRow())).resolves.toEqual({ x: 2 });
  });

  it("only counts posts created inside the trial window, excluding drafts", async () => {
    mockPrisma.post.findMany.mockResolvedValue([]);
    const trial = trialRow();

    await getTrialPlatformUsage("user-1", trial);

    expect(mockPrisma.post.findMany).toHaveBeenCalledWith({
      where: {
        importedNativeAccountId: null,
        userId: "user-1",
        createdAt: { gte: trial.startsAt },
        status: { notIn: ["draft"] },
      },
      select: { status: true, accountResults: true, accounts: { select: { id: true, platform: true } } },
    });
  });
});

describe("failed trial targets", () => {
  const accounts = [
    { id: "ig", platform: "instagram" },
    { id: "th", platform: "threads" },
  ];

  it("releases every slot for a fully failed post, including historical failures without results", () => {
    expect(getChargedTrialAccounts({ status: "failed", accounts })).toEqual([]);
    expect(getChargedTrialAccounts({ status: "failed", accounts, accountResults: { ig: { success: false } } })).toEqual(
      [],
    );
  });

  it("retains successful targets of a partially failed post for usage and retry credit", () => {
    expect(
      getChargedTrialAccounts({
        status: "failed",
        accounts,
        accountResults: {
          ig: { success: false },
          th: { success: true },
        },
      }),
    ).toEqual([accounts[1]]);
  });

  it.each(["scheduled", "pending", "published"])("counts %s targets", (status) => {
    expect(getChargedTrialAccounts({ status, accounts })).toEqual(accounts);
  });

  it("recalculates existing failures without a data migration", async () => {
    mockPrisma.post.findMany.mockResolvedValue([
      { status: "failed", accounts, accountResults: { ig: { success: false }, th: { success: true } } },
      { status: "failed", accounts, accountResults: null },
      { status: "published", accounts: [accounts[0]], accountResults: null },
    ]);
    await expect(getTrialPlatformUsage("user-1", trialRow())).resolves.toEqual({ instagram: 1, threads: 1 });
  });
});

describe("getTrialDaysRemaining", () => {
  it("rounds up so a partial last day still counts", () => {
    const trial = trialRow({ expiresAt: new Date("2026-07-26T06:00:00.000Z") });
    expect(getTrialDaysRemaining(trial, NOW)).toBe(1);
  });

  it("reports zero once the trial has ended", () => {
    const trial = trialRow({ expiresAt: new Date("2026-07-24T12:00:00.000Z") });
    expect(getTrialDaysRemaining(trial, NOW)).toBe(0);
  });
});
