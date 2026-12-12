import { NextRequest } from "next/server";

import { googleBusinessDraft, googleBusinessLink } from "@/lib/googlebusiness/handoff";
import { allowsMcpRestRequest, enforcesMcpRestScopes } from "@/lib/mcp/rest-scopes";
import { createSchedulerOpenApiDocument } from "@/lib/openapi/document";

beforeEach(() => {
  process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID = "test-client";
});
afterEach(() => {
  delete process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID;
  jest.restoreAllMocks();
});

it("issues a time-limited, encrypted handoff for the same signed-in user and makes no Google requests", () => {
  const network = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No requests expected"));
  const input = { action: "publish" as const, update: { summary: "Private draft" } };
  const link = googleBusinessLink("account-1", input);
  expect(link.requiresUserAction).toBe(true);
  expect(link.url).not.toContain(input.update.summary);
  const url = new URL(link.url);
  expect(url.pathname).toBe("/googlebusiness");
  expect(url.search).toBe("");
  const code = url.hash.slice(1);
  expect(googleBusinessDraft("account-1", { code })).toEqual(input);
  expect(() => googleBusinessDraft("another", { code })).toThrow();
  expect(() => googleBusinessDraft("account-1", { code: code.slice(5) })).toThrow();
  expect(() =>
    googleBusinessDraft("account-1", { code: Buffer.from(JSON.stringify(input)).toString("base64url") }),
  ).toThrow();
  jest.spyOn(Date, "now").mockReturnValue(Date.parse(link.expiresAt));
  expect(() => googleBusinessDraft("account-1", { code })).toThrow();
  expect(network).not.toHaveBeenCalled();
});
it("disables handoffs when no Google client is configured", () => {
  delete process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID;
  expect(() => googleBusinessLink("a", { action: "reviews" })).toThrow();
});
it("requires an appropriate MCP grant and publishes both route schemas", async () => {
  const req = new NextRequest("https://app.example/api/v1/googlebusiness", { method: "POST" });
  expect(enforcesMcpRestScopes(req)).toBe(true);
  await expect(allowsMcpRestRequest(req, "accounts:read")).resolves.toBe(false);
  await expect(allowsMcpRestRequest(req, "posts:write")).resolves.toBe(true);
  const doc = createSchedulerOpenApiDocument();
  expect(doc.paths?.["/api/v1/googlebusiness"]?.post).toBeDefined();
  expect(doc.paths?.["/api/connect/googlebusiness"]?.post).toBeDefined();
});
