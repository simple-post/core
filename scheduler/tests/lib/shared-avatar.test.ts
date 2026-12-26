import { createHmac } from "node:crypto";

import { GET } from "@/app/api/public-preview-media/route";
import { accountAvatarResponse } from "@/lib/accounts/avatar-image";
import { resolveShare } from "@/lib/post-shares/service";
import { prisma } from "@/lib/prisma";

import type { NextRequest } from "next/server";

jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: jest.fn() } } }));
jest.mock("@/lib/post-shares/service", () => ({ resolveShare: jest.fn() }));
jest.mock("@/lib/accounts/avatar-image", () => ({
  accountAvatarResponse: jest.fn(),
  avatarAccountSelect: { id: true },
}));

const share = { id: "share", token: "secret", creatorId: "owner", postId: "post", teamPost: null };
const sign = (text: string) => createHmac("sha256", share.token).update(text).digest("base64url");
const get = async (sig: string, account = "acct") => {
  const response = await GET({
    nextUrl: { searchParams: new URLSearchParams({ id: "share", account, sig }) },
  } as unknown as NextRequest);
  return response.status;
};

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(resolveShare).mockResolvedValue(share as never);
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({ id: "acct" } as never);
  jest.mocked(accountAvatarResponse).mockResolvedValue(new Response("image"));
});

it("serves a guest the picture of an account the shared post goes to", async () => {
  await expect(get(sign("avatar:acct"))).resolves.toBe(200);
  expect(prisma.connectedAccount.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: "acct", userId: "owner", posts: { some: { id: "post" } } } }),
  );
});

it("refuses other accounts, unsigned links and signatures made for a file", async () => {
  for (const [sig, account] of [
    [sign("avatar:acct"), "other"],
    ["", "acct"],
    [sign("acct"), "acct"],
  ])
    await expect(get(sig, account)).resolves.toBe(404);
  expect(accountAvatarResponse).not.toHaveBeenCalled();
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue(null);
  await expect(get(sign("avatar:acct"))).resolves.toBe(404);
});

it("stops with the share link", async () => {
  jest.mocked(resolveShare).mockRejectedValue(new Error("revoked"));
  await expect(get(sign("avatar:acct"))).resolves.toBe(404);
});
