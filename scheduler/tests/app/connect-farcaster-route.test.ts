import { NextRequest } from "next/server";

import { prepareFarcasterSigner, registerFarcasterSigner, verifyFarcasterConnection } from "@simple-post/sdk";

import { POST } from "@/app/api/connect/farcaster/route";
import { isSocialPlatformEnabled } from "@/lib/config";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: jest.fn() }));
jest.mock("@/lib/config", () => ({ ...jest.requireActual("@/lib/config"), isSocialPlatformEnabled: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  prepareFarcasterSigner: jest.fn(),
  registerFarcasterSigner: jest.fn(),
  verifyFarcasterConnection: jest.fn(),
}));
const destination = { fid: "42", instanceUrl: "https://node.example.org" };
const accessToken = "ed25519:" + "01".repeat(32);
const address = "0x" + "03".repeat(20);
const key = "0x" + "02".repeat(32);
function submit(body: Record<string, unknown>) {
  return POST(
    new NextRequest("https://simplepost.example/api/connect/farcaster", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...destination, ...body }),
    }),
  );
}
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "owner" } } as Awaited<ReturnType<typeof requireAuth>>);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(true);
  jest
    .mocked(verifyFarcasterConnection)
    .mockResolvedValue({ id: "42", username: "alex", displayName: "Alex", metadata: destination, canLike: true });
});
it("prepares typed data without saving or submitting any signer", async () => {
  jest.mocked(prepareFarcasterSigner).mockResolvedValue({ nonce: 13 } as never);
  const res = await submit({ prepare: { address, key } });
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(registerFarcasterSigner).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
it("stores only the verified destination in metadata, keeping the key out of the response", async () => {
  const res = await submit({ accessToken });
  expect(await res.json()).toEqual({ success: true });
  expect(verifyFarcasterConnection).toHaveBeenCalledWith(expect.objectContaining({ accessToken }), {
    requireScoped: true,
  });
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      platform: "farcaster",
      platformAccountId: "42",
      accessToken,
      userId: "owner",
      tokenMetadata: destination,
    }),
  );
});
it("rejects raw keys, arbitrary authorizations and expired signers", async () => {
  for (const data of [
    { accessToken: key },
    { accessToken, approval: { scopes: [3, 7] } },
    { prepare: { address, key }, accessToken },
  ]) {
    const res = await submit(data);
    expect(res.status).toBe(400);
  }
  expect(verifyFarcasterConnection).not.toHaveBeenCalled();
  jest.mocked(verifyFarcasterConnection).mockRejectedValue(new Error(accessToken));
  const rejected = await submit({ accessToken });
  expect(rejected.status).toBe(400);
  expect(await rejected.text()).not.toContain(accessToken);
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
