import { NextRequest } from "next/server";

import { GET, PUT } from "@/app/api/v1/signup-source/route";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";

const mockEnv = { SELF_HOSTED: false };
jest.mock("@/lib/env", () => ({
  env: new Proxy(jest.requireActual("@/lib/env").env, {
    get: (target, key) => (key === "SELF_HOSTED" ? mockEnv.SELF_HOSTED : Reflect.get(target, key)),
  }),
}));
jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: jest.fn(), update: jest.fn() } } }));

const DAY = 86_400_000;
const url = "http://localhost:3000/api/v1/signup-source";
function signedIn(ageDays: number) {
  jest
    .mocked(requireBrowserSession)
    .mockResolvedValue({ user: { id: "new-user", createdAt: new Date(Date.now() - ageDays * DAY) } } as never);
}
function put(body: string, origin?: string) {
  return PUT(new NextRequest(url, { method: "PUT", body, headers: origin ? { origin } : {} }));
}
async function question(): Promise<unknown> {
  const response = await GET(new NextRequest(url));
  return response.json();
}
beforeEach(() => {
  jest.resetAllMocks();
  mockEnv.SELF_HOSTED = false;
  signedIn(1);
});

it.each([
  [null, true],
  ["search", false],
  ["skipped", false],
])("asks only while there is no answer (%s)", async (signupSource, ask) => {
  jest.mocked(prisma.user.findUnique).mockResolvedValue({ signupSource } as never);
  expect(await question()).toEqual({ ask });
});

it("does not ask or accept answers from accounts older than 30 days", async () => {
  signedIn(31);
  expect(await question()).toEqual({ ask: false });
  expect(await put(JSON.stringify({ source: "search" }))).toHaveProperty("status", 403);
  expect(prisma.user.findUnique).not.toHaveBeenCalled();
  expect(prisma.user.update).not.toHaveBeenCalled();
});

it("does not ask on a self-hosted instance", async () => {
  mockEnv.SELF_HOSTED = true;
  expect(await question()).toEqual({ ask: false });
  expect(await put(JSON.stringify({ source: "search" }))).toHaveProperty("status", 403);
  expect(prisma.user.update).not.toHaveBeenCalled();
});

it.each(["ai_assistant", "skipped"])("stores %s on the signed-in account only", async (source) => {
  const response = await put(JSON.stringify({ source, userId: "someone-else" }));
  expect(response.status).toBe(200);
  expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: "new-user" }, data: { signupSource: source } });
});

it.each(['{"source":"free text"}', '{"source":["search"]}', "{}", "null", "not json"])(
  "rejects anything outside the fixed options (%s)",
  async (body) => {
    expect(await put(body)).toHaveProperty("status", 400);
    expect(prisma.user.update).not.toHaveBeenCalled();
  },
);

it("rejects a cross-origin answer", async () => {
  expect(await put(JSON.stringify({ source: "search" }), "https://example.invalid")).toHaveProperty("status", 403);
  expect(prisma.user.update).not.toHaveBeenCalled();
});
