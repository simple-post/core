import { NextRequest } from "next/server";

import { verifyHiveConnection } from "@simple-post/sdk";

import { POST } from "@/app/api/connect/hive/route";
import { createConnectionHandoff } from "@/lib/accounts/assistant-handoff";
import { isSocialPlatformEnabled } from "@/lib/config";
import { sanitizeDiagnostic } from "@/lib/error-reporting";
import { diagnosticText } from "@/lib/logger/error-fields";
import { isSensitiveKey } from "@/lib/logger/sensitive-keys";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: jest.fn() }));
jest.mock("@/lib/config", () => ({ ...jest.requireActual("@/lib/config"), isSocialPlatformEnabled: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), verifyHiveConnection: jest.fn() }));

const profile = {
  id: "author",
  username: "author",
  displayName: "@author",
  lastPost: undefined,
  lastRootPost: undefined,
};
const postingKey = "5" + "a".repeat(50);
const request = (handoffToken?: string, extra?: object) =>
  new NextRequest("https://simplepost.example/api/connect/hive", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "author", postingKey, handoffToken, ...extra }),
  });

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "user-1" } } as Awaited<ReturnType<typeof requireAuth>>);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(true);
  jest.mocked(verifyHiveConnection).mockResolvedValue(profile);
});

it("stores only the verified Hive identity and its encrypted secret field", async () => {
  const response = await POST(request(createConnectionHandoff("user-1", "hive")));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: "user-1",
      platform: "hive",
      platformAccountId: profile.id,
      username: profile.username,
      accessToken: postingKey,
    }),
  );
});
it("blocks disabled connections and cross-user handoffs before provider calls", async () => {
  const mismatch = await POST(request(createConnectionHandoff("user-2", "hive")));
  expect(mismatch.status).toBe(403);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(false);
  const disabled = await POST(request());
  expect(disabled.status).toBe(400);
  expect(verifyHiveConnection).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
it("redacts untrusted error details and never saves an unverified profile", async () => {
  jest.mocked(verifyHiveConnection).mockRejectedValueOnce(new Error(postingKey));
  const response = await POST(request());
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain(postingKey);
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("rejects master passwords, endpoint overrides and extra wallet input before verification", async () => {
  for (const extra of [{ postingKey: "P" + postingKey }, { node: "https://other.invalid" }, { ownerKey: postingKey }]) {
    const res = await POST(request(undefined, extra));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(postingKey);
  }
  expect(verifyHiveConnection).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
  for (const field of ["postingKey", "posting_key", "HIVE_POSTING_KEY"]) expect(isSensitiveKey(field)).toBe(true);
});

it("redacts private posting keys even in unstructured diagnostics", () => {
  for (const redact of [diagnosticText, sanitizeDiagnostic])
    expect(redact("postingKey=" + postingKey)).not.toContain(postingKey);
});
