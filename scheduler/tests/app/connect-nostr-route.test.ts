import { NextRequest } from "next/server";

import { connectNostrSigner, verifyNostrConnection } from "@simple-post/sdk";

import { POST } from "@/app/api/connect/nostr/route";
import { createConnectionHandoff } from "@/lib/accounts/assistant-handoff";
import { isSocialPlatformEnabled } from "@/lib/config";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: jest.fn() }));
jest.mock("@/lib/config", () => ({ ...jest.requireActual("@/lib/config"), isSocialPlatformEnabled: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  connectNostrSigner: jest.fn(),
  verifyNostrConnection: jest.fn(),
}));

const key = "bunker://" + "a".repeat(64) + "?relay=wss://relay.example&secret=test";
const relays = ["wss://relay.example/"];
const profile = {
  id: "a".repeat(64),
  username: "npub1abc" as const,
  displayName: "npub1abc",
  metadata: { relays, publicKey: "a".repeat(64) },
};
const request = (handoffToken?: string, socialOnly = true, accessToken = key) =>
  new NextRequest("https://simplepost.example/api/connect/nostr", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ relays, accessToken, handoffToken, socialOnly }),
  });

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "user-1" } } as Awaited<ReturnType<typeof requireAuth>>);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(true);
  jest.mocked(connectNostrSigner).mockResolvedValue("nip46:paired");
  jest.mocked(verifyNostrConnection).mockResolvedValue(profile);
});

it("binds the signer to the verified public key after checking a manual connection", async () => {
  const response = await POST(request(createConnectionHandoff("user-1", "nostr")));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: "user-1",
      platform: "nostr",
      platformAccountId: profile.id,
      username: profile.username,
      accessToken: "nip46:paired",
      tokenMetadata: profile.metadata,
    }),
  );
});
it("blocks disabled connections and cross-user handoffs before provider calls", async () => {
  const mismatch = await POST(request(createConnectionHandoff("user-2", "nostr")));
  expect(mismatch.status).toBe(403);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(false);
  const disabled = await POST(request());
  expect(disabled.status).toBe(400);
  expect(verifyNostrConnection).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
it("redacts untrusted error details and never saves an unverified profile", async () => {
  jest.mocked(verifyNostrConnection).mockRejectedValueOnce(new Error(key));
  const response = await POST(request());
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain(key);
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("requires explicit social-only key confirmation", async () => {
  const response = await POST(request(undefined, false));
  expect(response.status).toBe(400);
  expect(verifyNostrConnection).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
  expect(await response.text()).not.toContain(key);
});

it("rejects identity keys before contacting a signer", async () => {
  const response = await POST(request(undefined, true, "nsec1" + "z".repeat(58)));
  expect(response.status).toBe(400);
  expect(connectNostrSigner).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
