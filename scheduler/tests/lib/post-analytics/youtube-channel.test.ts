import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { getYouTubeChannelReport } from "@/lib/post-analytics/youtube-channel";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: jest.fn(), findFirst: jest.fn() },
  },
}));
jest.mock("@/lib/oauth/credential-health", () => ({ refreshConnectedAccountIfNeeded: jest.fn() }));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  decryptConnectedAccountSecrets: (account: unknown) => account,
  decryptTokenMetadata: (metadata: unknown) => metadata,
}));

const channel = { id: "one", userId: "user", platform: "youtube", displayName: "Studio", tokenMetadata: null };
const range = { from: "2026-03-08", to: "2026-03-08" };

beforeEach(() => {
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([channel] as never);
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue(channel as never);
  jest.mocked(refreshConnectedAccountIfNeeded).mockResolvedValue({ account: { accessToken: "token" } } as never);
});

afterEach(() => jest.restoreAllMocks());

it("requests channel-wide metrics by Pacific date and keeps a reported zero", async () => {
  const request = jest.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      columnHeaders: [
        "subscribersLost",
        "averageViewDuration",
        "unrequested",
        "estimatedMinutesWatched",
        "subscribersGained",
      ].map((name) => ({ name })),
      rows: [[0, 40, 100, 600, 5]],
    }),
  );
  const report = await getYouTubeChannelReport("user", "workspace", range);
  const url = new URL(String(request.mock.calls[0][0]));
  expect(Object.fromEntries(url.searchParams)).toEqual({
    ids: "channel==MINE",
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    metrics: "estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost",
  });
  expect(report).toMatchObject({
    status: "ok",
    metrics: { estimatedMinutesWatched: 600, averageViewDuration: 40, subscribersGained: 5, subscribersLost: 0 },
  });
  expect(report.metrics).not.toHaveProperty("unrequested");
  expect(prisma.connectedAccount.findFirst).toHaveBeenLastCalledWith({
    where: { id: "one", userId: "user", workspaceId: "workspace", platform: "youtube" },
  });
});

it("does not fetch an account outside the authorized user's workspace", async () => {
  const request = jest.spyOn(globalThis, "fetch");
  await expect(getYouTubeChannelReport("user", "workspace", { ...range, accountId: "other" })).rejects.toThrow(
    "YouTube channel not found.",
  );
  expect(request).not.toHaveBeenCalled();
});
