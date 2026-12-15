import { createHmac, randomUUID } from "node:crypto";

import { GET } from "@/app/api/media/worker/route";
import { mediaAccess } from "@/lib/media-library/service";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: jest.fn() } } }));
jest.mock("@/lib/media-library/service", () => ({ mediaAccess: jest.fn() }));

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
