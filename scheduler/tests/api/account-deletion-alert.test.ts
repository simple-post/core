import { NextRequest } from "next/server";

import { POST } from "@/app/api/v1/account-deletion/route";
import { sendTelegramOperatorAlert } from "@/lib/logger/telegram";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: jest.fn() }));
jest.mock("@/lib/middleware/origin", () => ({ hasAllowedOrigin: () => true }));
jest.mock("@/lib/logger/telegram", () => ({ sendTelegramOperatorAlert: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    accountDeletionRequest: { createManyAndReturn: jest.fn(), findUnique: jest.fn() },
    teamWorkspace: { count: jest.fn() },
  },
}));

const created = { id: "request-1", requestedAt: new Date("2026-12-24T10:00:00Z") };
const request = () =>
  POST(
    new NextRequest("http://localhost:3000/api/v1/account-deletion", {
      method: "POST",
      body: JSON.stringify({ confirmed: true }),
    }),
  );
const signIn = (email: string) =>
  jest
    .mocked(requireBrowserSession)
    .mockResolvedValue({ user: { id: "user-1", email, name: "Casey Example" } } as never);

beforeEach(() => {
  jest.clearAllMocks();
  signIn("casey@example.invalid");
  jest.mocked(sendTelegramOperatorAlert).mockResolvedValue(true);
  jest.mocked(prisma.accountDeletionRequest.createManyAndReturn).mockResolvedValue([created] as never);
  jest.mocked(prisma.teamWorkspace.count).mockResolvedValue(0);
});

it("alerts the operator with the seven-day deadline and without personal details", async () => {
  await expect(request()).resolves.toMatchObject({ status: 200 });
  expect(sendTelegramOperatorAlert).toHaveBeenCalledTimes(1);
  const [text] = jest.mocked(sendTelegramOperatorAlert).mock.calls[0];
  expect(text).toContain("2026-12-31");
  expect(text).toContain("/admin/account-deletion?id=request-1");
  expect(text).not.toMatch(/casey/i);
});

it("does not alert for repeated requests or the App Review account", async () => {
  jest.mocked(prisma.accountDeletionRequest.createManyAndReturn).mockResolvedValueOnce([]);
  await expect(request()).resolves.toMatchObject({ status: 200 });
  signIn("demo@simplepost.social");
  await expect(request()).resolves.toMatchObject({ status: 200 });
  expect(sendTelegramOperatorAlert).not.toHaveBeenCalled();
});

it("accepts the request when the alert fails", async () => {
  jest.mocked(sendTelegramOperatorAlert).mockRejectedValue(new Error("offline"));
  await expect(request()).resolves.toMatchObject({ status: 200 });
});
