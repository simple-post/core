jest.mock("@/lib/outbound-mentions", () => ({
  allowsPlatform: jest.fn(),
  allowedPlatforms: async () => ["x", "twitter", "linkedin", "facebook", "instagram"],
}));
import { lookupMentionCandidates } from "@/lib/accounts/mention-candidates";
import { reserveXMentionLookup } from "@/lib/accounts/x-mention-budget";
import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { allowsPlatform } from "@/lib/outbound-mentions";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/accounts/x-mention-budget", () => ({ reserveXMentionLookup: jest.fn() }));
jest.mock("@/lib/billing/subscriptions", () => ({ assertActiveSubscription: jest.fn() }));
jest.mock("@/lib/oauth/credential-health", () => ({
  refreshConnectedAccountIfNeeded: jest.fn(),
}));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  decryptConnectedAccountSecrets: (account: unknown) => account,
}));
jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: jest.fn() } } }));

const find = prisma.connectedAccount.findFirst as jest.Mock;
const originalFetch = global.fetch;
const input = {
  accountId: "destination",
  workspaceId: "team",
  userId: "owner",
  canEdit: true,
  query: "@ashley",
  mode: "exact" as const,
};
const account = {
  platform: "x",
  platformAccountId: "555",
  accessToken: "connected-token",
  scope: "users.read tweet.read",
};
const originalEnv = process.env;
let request: jest.Mock;

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(allowsPlatform).mockResolvedValue(true);
  (refreshConnectedAccountIfNeeded as jest.Mock).mockImplementation(async (account: unknown) => ({ account }));
  request = jest.fn();
  global.fetch = request;
  process.env = {
    ...originalEnv,
    LINKEDIN_MENTION_LOOKUP: "true",
    FACEBOOK_PAGE_SEARCH: "true",
    FACEBOOK_CLIENT_ID: "app-id",
    FACEBOOK_CLIENT_SECRET: "test-secret",
  };
  find.mockResolvedValue(account);
});
afterEach(() => {
  global.fetch = originalFetch;
  process.env = originalEnv;
});

it("scopes every source account and rejects missing, preview and viewer X requests without spending", async () => {
  find.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...account, tokenMetadata: { previewOnly: true } });
  await expect(lookupMentionCandidates(input)).rejects.toMatchObject({ statusCode: 404 });
  expect(find).toHaveBeenCalledWith({ where: { id: "destination", userId: "owner", workspaceId: "team" } });
  await expect(lookupMentionCandidates(input)).rejects.toMatchObject({ statusCode: 400 });
  await expect(lookupMentionCandidates({ ...input, canEdit: false })).rejects.toMatchObject({ statusCode: 403 });
  expect(reserveXMentionLookup).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ["personal", null],
  ["team", "team"],
])(
  "checks the %s connection owner's active subscription before any X lookup reservation",
  async (_label, workspaceId) => {
    jest
      .mocked(assertActiveSubscription)
      .mockRejectedValueOnce(Object.assign(new Error("Inactive subscription"), { statusCode: 402 }));
    await expect(lookupMentionCandidates({ ...input, workspaceId })).rejects.toMatchObject({ statusCode: 402 });
    expect(assertActiveSubscription).toHaveBeenCalledWith(
      "owner",
      expect.objectContaining({ platform: "x", connectedAccountId: "destination" }),
    );
    expect(reserveXMentionLookup).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  },
);

it("requires an active personal account for new live Facebook Page requests", async () => {
  find.mockResolvedValue({ ...account, platform: "facebook" });
  jest
    .mocked(assertActiveSubscription)
    .mockRejectedValueOnce(Object.assign(new Error("Inactive subscription"), { statusCode: 402 }));
  await expect(
    lookupMentionCandidates({ ...input, workspaceId: null, mode: "search", query: "SimplePost" }),
  ).rejects.toMatchObject({ statusCode: 402 });
  expect(request).not.toHaveBeenCalled();
});

it("rejects known insufficient X grants before refreshing or spending and permits historical unknown grants", async () => {
  find
    .mockResolvedValueOnce({ ...account, scope: "tweet.read tweet.write" })
    .mockResolvedValueOnce({ ...account, scope: "users.read tweet.write" })
    .mockResolvedValueOnce({ ...account, scope: null });
  await expect(lookupMentionCandidates(input)).rejects.toThrow("users.read");
  await expect(lookupMentionCandidates(input)).rejects.toThrow("tweet.read");
  expect(refreshConnectedAccountIfNeeded).not.toHaveBeenCalled();
  expect(reserveXMentionLookup).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json({ data: { id: "42", username: "ashley", name: "Ashley" } }));
  expect(await lookupMentionCandidates(input)).toMatchObject({ candidates: [{ id: "42" }] });
});

it("resolves exact X handles with one read and no name-search fallback", async () => {
  request
    .mockResolvedValueOnce(
      Response.json({ data: { id: "42", username: "Ashley", name: "Ashley Danielle", secret: "omit" } }),
    )
    .mockResolvedValueOnce(Response.json({ errors: [{ type: "https://api.x.com/2/problems/resource-not-found" }] }));
  expect(await lookupMentionCandidates(input)).toEqual({
    candidates: [{ id: "42", name: "Ashley Danielle", username: "Ashley" }],
  });
  expect(reserveXMentionLookup).toHaveBeenCalledWith("owner", 1);
  expect(request.mock.calls[0][0].href).toBe("https://api.x.com/2/users/by/username/ashley");
  expect(await lookupMentionCandidates(input)).toEqual({ candidates: [] });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][1].headers.Authorization).toBe("Bearer connected-token");
});

it("reserves five X results before explicit keyword search and never follows pagination", async () => {
  request.mockResolvedValue(
    Response.json({ data: [{ id: "1", username: "ash", name: "Ashley" }], meta: { next_token: "more" } }),
  );
  const search = { ...input, mode: "search" as const, query: "Ashley Danielle" };
  expect(await lookupMentionCandidates(search)).toEqual({ candidates: [{ id: "1", username: "ash", name: "Ashley" }] });
  expect(request.mock.calls[0][0].pathname).toBe("/2/users/search");
  expect(request.mock.calls[0][0].searchParams.get("max_results")).toBe("5");
  expect(reserveXMentionLookup).toHaveBeenCalledWith("owner", 5);
  jest.mocked(reserveXMentionLookup).mockRejectedValueOnce(new Error("over budget"));
  await expect(lookupMentionCandidates(search)).rejects.toThrow("over budget");
  expect(request).toHaveBeenCalledTimes(1);
});

it("rejects malformed or overlong lookups before charging and surfaces restricted or throttled providers", async () => {
  await expect(lookupMentionCandidates({ ...input, query: "@bad/name" })).rejects.toMatchObject({ statusCode: 400 });
  await expect(lookupMentionCandidates({ ...input, mode: "search", query: "a".repeat(51) })).rejects.toMatchObject({
    statusCode: 400,
  });
  expect(reserveXMentionLookup).not.toHaveBeenCalled();
  request
    .mockResolvedValueOnce(new Response("", { status: 429 }))
    .mockResolvedValueOnce(new Response("", { status: 403 }));
  await expect(lookupMentionCandidates(input)).rejects.toMatchObject({ statusCode: 429 });
  await expect(lookupMentionCandidates(input)).rejects.toMatchObject({ statusCode: 400 });
});

it("looks up an exact LinkedIn follower URL without inventing their name or following the pasted URL", async () => {
  find.mockResolvedValue({
    ...account,
    platform: "linkedin",
    platformAccountId: "urn:li:organization:555",
    scope: "r_organization_followers",
  });
  request.mockResolvedValueOnce(Response.json({ elements: [{ member: "urn:li:person:a1" }] }));
  const result = await lookupMentionCandidates({ ...input, query: "linkedin.com/in/ashley-1/?trk=123" });
  expect(result.candidates).toEqual([{ id: "urn:li:person:a1", name: "", username: "ashley-1" }]);
  const url = request.mock.calls[0][0];
  expect(url.origin + url.pathname).toBe("https://api.linkedin.com/rest/vanityUrl");
  expect(url.searchParams.get("q")).toBe("vanityUrlAsOrganization");
  expect(url.searchParams.get("vanityUrl")).toBe("https://www.linkedin.com/in/ashley-1");
  expect(url.searchParams.get("organization")).toBe("urn:li:organization:555");
  await expect(
    lookupMentionCandidates({ ...input, query: "https://linkedin.com.example/in/test" }),
  ).rejects.toMatchObject({ statusCode: 400 });
  await expect(lookupMentionCandidates({ ...input, query: "Al", mode: "search" })).rejects.toMatchObject({
    statusCode: 400,
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it("uses the app token and returns only Page IDs and names for public Facebook Page search", async () => {
  find.mockResolvedValue({ ...account, platform: "facebook" });
  request.mockResolvedValue(
    Response.json({
      data: [
        { id: "345", name: "SimplePost", other: "omit" },
        { id: "bad", name: "Bad" },
      ],
    }),
  );
  const search = { ...input, mode: "search" as const, query: "SimplePost" };
  expect(await lookupMentionCandidates(search)).toEqual({ candidates: [{ id: "345", name: "SimplePost" }] });
  expect(request.mock.calls[0][0].pathname).toBe("/v25.0/pages/search");
  expect(request.mock.calls[0][1].headers.Authorization).toBe("Bearer app-id|test-secret");
  delete process.env.FACEBOOK_PAGE_SEARCH;
  await expect(lookupMentionCandidates(search)).rejects.toThrow("unavailable");
  expect(request).toHaveBeenCalledTimes(1);
});

it("uses an authorized Unified Login account to verify an exact Instagram professional handle", async () => {
  const unified = {
    ...account,
    platform: "instagram",
    scope: "instagram_basic,instagram_manage_insights",
    tokenMetadata: { instagramLogin: "facebook" },
  };
  find.mockResolvedValue(unified);
  request
    .mockResolvedValueOnce(Response.json({ business_discovery: { id: "123", username: "Ashley", name: "Ashley D." } }))
    .mockResolvedValueOnce(Response.json({ business_discovery: null }));
  expect(await lookupMentionCandidates(input)).toEqual({
    candidates: [{ id: "123", username: "Ashley", name: "Ashley D." }],
  });
  expect(request.mock.calls[0][0].pathname).toBe("/v25.0/555");
  expect(request.mock.calls[0][0].searchParams.get("fields")).toBe(
    "business_discovery.username(ashley){id,username,name}",
  );
  expect(await lookupMentionCandidates(input)).toEqual({ candidates: [] });
  find
    .mockResolvedValueOnce({ ...unified, tokenMetadata: null })
    .mockResolvedValueOnce({ ...unified, scope: "instagram_basic" });
  await expect(lookupMentionCandidates(input)).rejects.toThrow("manually");
  await expect(lookupMentionCandidates(input)).rejects.toThrow("manually");
  expect(request).toHaveBeenCalledTimes(2);
});

it("treats only the non-transient Meta user-not-found error as an undiscoverable Instagram target", async () => {
  find.mockResolvedValue({
    ...account,
    platform: "instagram",
    scope: "instagram_basic,instagram_manage_insights",
    tokenMetadata: { instagramLogin: "facebook" },
  });
  const failure = (code: number, error_subcode?: number, is_transient = false) =>
    Response.json(
      {
        error: { code, error_subcode, is_transient, message: "raw provider details" },
      },
      { status: 400 },
    );
  request
    .mockResolvedValueOnce(failure(110, 2_207_013))
    .mockResolvedValueOnce(failure(110))
    .mockResolvedValueOnce(failure(190, 2_207_013))
    .mockResolvedValueOnce(failure(10))
    .mockResolvedValueOnce(failure(110, 2_207_013, true));
  expect(await lookupMentionCandidates(input)).toEqual({ candidates: [] });
  for (let i = 0; i < 3; i++) {
    await expect(lookupMentionCandidates(input)).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/^Instagram could not verify/),
    });
  }
  await expect(lookupMentionCandidates(input)).rejects.toMatchObject({ statusCode: 503 });
});

it("checks the workspace actor before reserving paid X lookups", async () => {
  jest.mocked(allowsPlatform).mockResolvedValueOnce(false);
  await expect(lookupMentionCandidates({ ...input, actorId: "viewer" })).rejects.toMatchObject({ statusCode: 403 });
  expect(allowsPlatform).toHaveBeenCalledWith(expect.anything(), "owner", "x", "viewer");
  expect(reserveXMentionLookup).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});
