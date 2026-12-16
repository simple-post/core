import { NextRequest } from "next/server";

import { POST } from "@/app/api/media/series/route";
import { prisma } from "@/lib/prisma";

const userId = "series-nonpilot";
jest.mock("@/lib/middleware/auth", () => ({
  requireBrowserSession: async () => ({ user: { id: "series-nonpilot" } }),
}));
jest.mock("@/lib/partner/local", () => ({
  ...jest.requireActual("@/lib/partner/local"),
  ownOrigin: () => "https://app.example.invalid",
}));
async function request(action: string) {
  return POST(
    new NextRequest("https://app.example.invalid/api/media/series", {
      method: "POST",
      headers: { origin: "https://app.example.invalid", "content-type": "application/json" },
      body: JSON.stringify({ action }),
    }),
  );
}
it("keeps all series endpoints unavailable to non-pilot accounts even if a grant is added", async () => {
  const original = { ...process.env };
  try {
    process.env.POST_MEDIA_SECRET = "x".repeat(32);
    process.env.PARTNER_LINK_SECRET = "y".repeat(32);
    process.env.GLOBAL_FEATURES = "MEDIA";
    await prisma.user.create({
      data: { id: userId, email: "series-nonpilot@example.invalid", emailVerified: true, name: "Regular" },
    });
    for (const grant of [false, true]) {
      if (grant) await prisma.userFeature.create({ data: { userId, feature: "MEDIA" } });
      for (const action of ["setup", "status", "preview", "render", "captions", "start", "pause", "cancel", "resume"]) {
        const response = await request(action);
        expect(response.status).toBe(404);
      }
    }
    expect(await prisma.mediaSeries.count({ where: { userId } })).toBe(0);
    expect(await prisma.mediaCaptionRequest.count({ where: { userId } })).toBe(0);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({ mediaOwnerId: null });
  } finally {
    process.env = original;
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
});
