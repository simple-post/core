import { createHash, createHmac, randomUUID } from "node:crypto";

import { GET } from "@/app/api/media/worker/route";
import { mediaScope, mediaAccess } from "@/lib/media-library/service";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    workspaceLibrary: { findMany: jest.fn() },
    teamMember: { findMany: jest.fn() },
    user: { findUnique: jest.fn() },
  },
}));
jest.mock("@/lib/media-library/service", () => ({ mediaScope: jest.fn(), mediaAccess: jest.fn() }));

it("requires a fresh worker proof and checks current access for each job", async () => {
  const secret = randomUUID();
  const owner = "post_" + "a".repeat(40);
  const old = process.env.POST_MEDIA_SECRET;
  process.env.POST_MEDIA_SECRET = secret;
  const request = (time = String(Date.now()), key = secret) =>
    GET(
      new Request("https://example.test/api/media/worker", {
        headers: {
          "x-media-owner": owner,
          "x-media-time": time,
          "x-media-signature": createHmac("sha256", key)
            .update("simplepost/worker/v1/" + owner + "/" + time)
            .digest("hex"),
        },
      }),
    );
  try {
    await expect(request(String(Date.now() - 120_000))).resolves.toMatchObject({ status: 403 });
    await expect(request(undefined, randomUUID())).resolves.toMatchObject({ status: 403 });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: "owner" });
    (mediaAccess as jest.Mock).mockResolvedValueOnce("basic").mockRejectedValueOnce(new Error("Revoked"));
    const response = await request();
    expect(await response.json()).toEqual({ tier: "basic" });
    await expect(request()).resolves.toMatchObject({ status: 403 });
    expect(mediaAccess).toHaveBeenCalledWith("owner");
  } finally {
    if (old === undefined) delete process.env.POST_MEDIA_SECRET;
    else process.env.POST_MEDIA_SECRET = old;
  }
});

it("checks workspace ownership and current editor access for each signed team job", async () => {
  const secret = randomUUID();
  const old = process.env.POST_MEDIA_SECRET;
  process.env.POST_MEDIA_SECRET = secret;
  const subject = "workspace:team";
  const owner =
    "post_" +
    createHash("sha256")
      .update("media/v1/" + subject)
      .digest("hex")
      .slice(0, 40);
  const time = String(Date.now());
  const request = () =>
    GET(
      new Request("https://example.test/api/media/worker", {
        headers: {
          "x-media-owner": owner,
          "x-media-time": time,
          "x-media-signature": createHmac("sha256", secret)
            .update("simplepost/worker/v1/" + owner + "/" + time)
            .digest("hex"),
        },
      }),
    );
  try {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.workspaceLibrary.findMany as jest.Mock)
      .mockResolvedValueOnce([{ subject: "workspace:foreign", workspaceId: "foreign" }])
      .mockResolvedValue([{ subject, workspaceId: "team" }]);
    await expect(request()).resolves.toMatchObject({ status: 403 });
    expect(prisma.teamMember.findMany).not.toHaveBeenCalled();
    (prisma.teamMember.findMany as jest.Mock).mockResolvedValue([{ userId: "editor" }]);
    (mediaScope as jest.Mock).mockResolvedValueOnce("team").mockRejectedValueOnce(new Error("revoked"));
    (mediaAccess as jest.Mock).mockResolvedValueOnce("advanced");
    const response = await request();
    expect(await response.json()).toEqual({ tier: "advanced" });
    expect(mediaScope).toHaveBeenCalledWith("editor", "team");
    await expect(request()).resolves.toMatchObject({ status: 403 });
    (prisma.teamMember.findMany as jest.Mock).mockResolvedValue([]);
    await expect(request()).resolves.toMatchObject({ status: 403 });
  } finally {
    if (old === undefined) delete process.env.POST_MEDIA_SECRET;
    else process.env.POST_MEDIA_SECRET = old;
  }
});
