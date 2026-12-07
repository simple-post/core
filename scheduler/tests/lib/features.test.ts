import { Feature } from "@prisma/client";

import {
  canCreateTeamWorkspace,
  getUserFeatures,
  grantedTeamWorkspace,
  hasFeature,
  requireImageFitting,
} from "@/lib/features";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    userFeature: { findUnique: jest.fn(), findMany: jest.fn() },
    user: { findUnique: jest.fn() },
    teamInvite: { findFirst: jest.fn() },
  },
}));

beforeEach(() => jest.resetAllMocks());

it("defaults to disabled and scopes lookup to the user and enum", async () => {
  jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
  expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(false);
  expect(prisma.userFeature.findUnique).toHaveBeenCalledWith({
    where: { userId_feature: { userId: "user-a", feature: Feature.IMAGE_FITTING } },
    select: { userId: true },
  });
});

it("rechecks grants so revocation takes effect on the next call", async () => {
  jest
    .mocked(prisma.userFeature.findUnique)
    .mockResolvedValueOnce({ userId: "user-a" } as never)
    .mockResolvedValueOnce(null);
  await expect(requireImageFitting("user-a")).resolves.toBeUndefined();
  await expect(requireImageFitting("user-a")).rejects.toMatchObject({ statusCode: 403 });
});

it("does not grant access on database failures", async () => {
  jest.mocked(prisma.userFeature.findUnique).mockRejectedValue(new Error("DB unavailable"));
  await expect(requireImageFitting("user-a")).rejects.toThrow("DB unavailable");
});

it("lists only grants belonging to the authenticated user", async () => {
  jest.mocked(prisma.userFeature.findMany).mockResolvedValue([{ feature: Feature.IMAGE_FITTING }] as never);
  expect(await getUserFeatures("user-a")).toEqual([Feature.IMAGE_FITTING]);
  expect(prisma.userFeature.findMany).toHaveBeenCalledWith({
    where: { userId: "user-a" },
    select: { feature: true },
  });
});

describe("GLOBAL_FEATURES", () => {
  afterEach(() => {
    delete process.env.GLOBAL_FEATURES;
  });

  it("opens team workspaces and the inbox to everyone only when listed globally", async () => {
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    jest.mocked(prisma.userFeature.findMany).mockResolvedValue([]);
    expect(await hasFeature("other", Feature.TEAM_WORKSPACES)).toBe(false);
    expect(await hasFeature("other", Feature.SOCIAL_INBOX)).toBe(false);
    process.env.GLOBAL_FEATURES = "TEAM_WORKSPACES,SOCIAL_INBOX";
    expect(await hasFeature("other", Feature.TEAM_WORKSPACES)).toBe(true);
    expect(await hasFeature("other", Feature.SOCIAL_INBOX)).toBe(true);
    expect(await canCreateTeamWorkspace("other")).toBe(true);
    expect(await getUserFeatures("other")).toEqual([Feature.TEAM_WORKSPACES, Feature.SOCIAL_INBOX]);
  });

  it("grants a globally enabled feature without consulting or needing a grant", async () => {
    process.env.GLOBAL_FEATURES = "IMAGE_FITTING";
    expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(true);
    await expect(requireImageFitting("user-a")).resolves.toBeUndefined();
    expect(prisma.userFeature.findUnique).not.toHaveBeenCalled();
  });

  it("reports globally enabled features to the UI alongside the user's own grants", async () => {
    process.env.GLOBAL_FEATURES = " image_fitting ";
    jest.mocked(prisma.userFeature.findMany).mockResolvedValue([{ feature: Feature.IMAGE_FITTING }] as never);
    expect(await getUserFeatures("user-a")).toEqual([Feature.IMAGE_FITTING]);
  });

  it("ignores unknown names and falls back to per-user grants", async () => {
    process.env.GLOBAL_FEATURES = "NOT_A_FEATURE";
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(false);
    expect(prisma.userFeature.findUnique).toHaveBeenCalled();
  });

  it("reverts to grants alone once the variable is unset", async () => {
    process.env.GLOBAL_FEATURES = "IMAGE_FITTING";
    expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(true);
    delete process.env.GLOBAL_FEATURES;
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(false);
  });
});

describe("team workspace beta", () => {
  const user = (memberships: number, emailVerified = true) =>
    ({
      email: "Member@Example.com",
      emailVerified,
      teamMemberships: Array.from({ length: memberships }, () => ({ workspaceId: "studio" })),
    }) as never;

  it("lets a granted owner create workspaces", async () => {
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue({ userId: "owner" } as never);
    expect(await hasFeature("owner", Feature.TEAM_WORKSPACES)).toBe(true);
    expect(await canCreateTeamWorkspace("owner")).toBe(true);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("gives members access through a workspace whose owner holds the grant", async () => {
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    jest.mocked(prisma.user.findUnique).mockResolvedValue(user(1));
    expect(await hasFeature("member", Feature.TEAM_WORKSPACES)).toBe(true);
    expect(await canCreateTeamWorkspace("member")).toBe(false);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "member" },
      select: expect.objectContaining({
        teamMemberships: { where: { workspace: grantedTeamWorkspace }, select: { workspaceId: true }, take: 1 },
      }),
    });
    expect(prisma.teamInvite.findFirst).not.toHaveBeenCalled();
  });

  it("lets a verified invitee see and accept an invitation from a granted workspace", async () => {
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    jest.mocked(prisma.userFeature.findMany).mockResolvedValue([]);
    jest.mocked(prisma.user.findUnique).mockResolvedValue(user(0));
    jest.mocked(prisma.teamInvite.findFirst).mockResolvedValue({ id: "invite" } as never);
    expect(await hasFeature("invitee", Feature.TEAM_WORKSPACES)).toBe(true);
    expect(await getUserFeatures("invitee")).toEqual([Feature.TEAM_WORKSPACES]);
    expect(prisma.teamInvite.findFirst).toHaveBeenCalledWith({
      where: { email: "member@example.com", expiresAt: { gt: expect.any(Date) }, workspace: grantedTeamWorkspace },
      select: { id: true },
    });
  });

  it("keeps everyone else out, including unverified invitees and other features", async () => {
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    jest.mocked(prisma.user.findUnique).mockResolvedValueOnce(user(0, false));
    expect(await hasFeature("unverified", Feature.TEAM_WORKSPACES)).toBe(false);
    expect(prisma.teamInvite.findFirst).not.toHaveBeenCalled();
    jest.mocked(prisma.user.findUnique).mockResolvedValueOnce(user(0));
    jest.mocked(prisma.teamInvite.findFirst).mockResolvedValueOnce(null);
    expect(await hasFeature("stranger", Feature.TEAM_WORKSPACES)).toBe(false);
    jest.mocked(prisma.user.findUnique).mockResolvedValue(user(1));
    expect(await hasFeature("member", Feature.SOCIAL_INBOX)).toBe(false);
  });

  it("requires the owner's grant, not just any workspace, for inherited access", () => {
    expect(grantedTeamWorkspace).toEqual({ creator: { features: { some: { feature: Feature.TEAM_WORKSPACES } } } });
  });
});

it("keeps video editor access limited to the granted account despite GLOBAL_FEATURES", async () => {
  const original = process.env.GLOBAL_FEATURES;
  process.env.GLOBAL_FEATURES = "VIDEO_EDITOR";
  try {
    jest
      .mocked(prisma.userFeature.findUnique)
      .mockResolvedValueOnce({ userId: "pilot" } as never)
      .mockResolvedValueOnce(null);
    jest
      .mocked(prisma.userFeature.findMany)
      .mockResolvedValueOnce([{ feature: Feature.VIDEO_EDITOR }] as never)
      .mockResolvedValue([]);
    expect(await hasFeature("pilot", Feature.VIDEO_EDITOR)).toBe(true);
    expect(await hasFeature("ordinary", Feature.VIDEO_EDITOR)).toBe(false);
    expect(prisma.userFeature.findUnique).toHaveBeenLastCalledWith({
      where: { userId_feature: { userId: "ordinary", feature: Feature.VIDEO_EDITOR } },
      select: { userId: true },
    });
    expect(await getUserFeatures("pilot")).toEqual([Feature.VIDEO_EDITOR]);
    expect(await getUserFeatures("ordinary")).toEqual([]);
  } finally {
    if (original === undefined) delete process.env.GLOBAL_FEATURES;
    else process.env.GLOBAL_FEATURES = original;
  }
});
