import { disconnectAccount } from "@/lib/accounts/disconnect";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { purgeRequestedYouTubeData } from "@/lib/youtube/retention";
import { revokeYouTubeTokens } from "@/lib/youtube/revocation";

const userId = "youtube-revocation";
const workspaceId = "youtube-revocation-team";
const day = 24 * 60 * 60_000;
const originalFetch = global.fetch;
const fetchMock = jest.fn();
const queue = () => prisma.youTubeTokenRevocation.findMany({ where: { userId } });
const revokedTokens = () => fetchMock.mock.calls.map(([, init]) => new URLSearchParams(String(init.body)).get("token"));

async function connect(
  id: string,
  data: { platform?: string; channel?: string; team?: boolean; refresh?: string | null } = {},
) {
  await prisma.connectedAccount.create({
    data: {
      id,
      userId,
      workspaceId: data.team ? workspaceId : null,
      platform: data.platform ?? "youtube",
      platformAccountId: data.channel ?? "UC-one",
      ...encryptConnectedAccountSecrets({
        accessToken: `access-${id}`,
        refreshToken: data.refresh === undefined ? `refresh-${id}` : data.refresh,
      }),
    },
  });
}

beforeEach(async () => {
  fetchMock.mockReset().mockImplementation(async () => new Response(null, { status: 200 }));
  global.fetch = fetchMock;
  await prisma.user.deleteMany({ where: { id: userId } });
  // Other suites delete YouTube connections too, and the worker is not scoped to a user.
  await prisma.youTubeTokenRevocation.deleteMany();
  await prisma.user.create({ data: { id: userId, name: "Revocation", email: "youtube-revocation@example.invalid" } });
  await prisma.teamWorkspace.create({
    data: { id: workspaceId, name: "Revocation team", icon: "📺", description: "", creatorId: userId },
  });
});

afterAll(async () => {
  global.fetch = originalFetch;
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.youTubeTokenRevocation.deleteMany({ where: { userId } });
  await prisma.$disconnect();
});

test("disconnecting revokes the refresh token at Google and forgets it", async () => {
  await connect("yt-one");
  await disconnectAccount(userId, null, "yt-one");
  expect(fetchMock).toHaveBeenCalledWith(
    "https://oauth2.googleapis.com/revoke",
    expect.objectContaining({ method: "POST" }),
  );
  expect(revokedTokens()).toEqual(["refresh-yt-one"]);
  expect(await queue()).toEqual([]);
});

test("uses the access token without a refresh token and ignores other platforms", async () => {
  await connect("yt-access", { refresh: null });
  await connect("x-one", { platform: "x" });
  await disconnectAccount(userId, null, "x-one");
  expect(fetchMock).not.toHaveBeenCalled();
  await disconnectAccount(userId, null, "yt-access");
  expect(revokedTokens()).toEqual(["access-yt-access"]);
});

test("keeps the shared grant until the channel's last connection is removed", async () => {
  await connect("yt-personal");
  await connect("yt-team", { team: true });
  await disconnectAccount(userId, null, "yt-personal");
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await queue()).toEqual([]);
  await disconnectAccount(userId, workspaceId, "yt-team");
  expect(revokedTokens()).toEqual(["refresh-yt-team"]);
});

test("a Google outage never blocks the disconnect, stores no plain token and is retried", async () => {
  fetchMock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  await connect("yt-retry");
  await disconnectAccount(userId, null, "yt-retry");
  expect(await prisma.connectedAccount.count({ where: { id: "yt-retry" } })).toBe(0);
  const [job] = await queue();
  expect(job.attempts).toBe(1);
  expect(job.token).not.toContain("refresh-yt-retry");
  await revokeYouTubeTokens();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await revokeYouTubeTokens({ now: new Date(Date.now() + 2 * 60_000) });
  expect(revokedTokens()).toEqual(["refresh-yt-retry", "refresh-yt-retry"]);
  expect(await queue()).toEqual([]);
});

test("a late retry does not revoke a channel the user has reconnected", async () => {
  fetchMock.mockRejectedValueOnce(new Error("offline"));
  await connect("yt-before");
  await disconnectAccount(userId, null, "yt-before");
  await connect("yt-after");
  await revokeYouTubeTokens({ now: new Date(Date.now() + 2 * 60_000) });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(await queue()).toEqual([]);
});

test("treats an already revoked token as finished", async () => {
  fetchMock.mockImplementationOnce(async () => Response.json({ error: "invalid_token" }, { status: 400 }));
  await connect("yt-gone");
  await disconnectAccount(userId, null, "yt-gone");
  expect(await queue()).toEqual([]);
});

test("covers workspace deletion, account deletion requests and account erasure", async () => {
  await connect("yt-workspace", { team: true, channel: "UC-workspace" });
  await prisma.teamWorkspace.delete({ where: { id: workspaceId } });
  await connect("yt-request", { channel: "UC-request" });
  await prisma.accountDeletionRequest.create({ data: { userId, requestedAt: new Date(Date.now() - 2 * day) } });
  await purgeRequestedYouTubeData();
  await connect("yt-erased", { channel: "UC-erased" });
  await prisma.user.delete({ where: { id: userId } });
  await revokeYouTubeTokens({ now: new Date(Date.now() + 60_000) });
  expect(revokedTokens().toSorted()).toEqual(["refresh-yt-erased", "refresh-yt-request", "refresh-yt-workspace"]);
  expect(await queue()).toEqual([]);
});

test("deletes a token that could not be revoked before the seven-day limit", async () => {
  fetchMock.mockRejectedValue(new Error("offline"));
  await connect("yt-stuck");
  await disconnectAccount(userId, null, "yt-stuck");
  await revokeYouTubeTokens({ now: new Date(Date.now() + 6 * day + 60_000) });
  expect(await queue()).toEqual([]);
});
