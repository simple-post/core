import { NextRequest } from "next/server";

import { Feature } from "@prisma/client";

import { POST } from "@/app/api/v1/video/depth/route";
import { hasFeature } from "@/lib/features";
import { requireAuth } from "@/lib/middleware/auth";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/middleware/origin", () => ({ hasAllowedOrigin: () => true }));
jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));

it("denies authenticated accounts without the video editor grant before forwarding their photo", async () => {
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "ordinary" } } as never);
  jest.mocked(hasFeature).mockResolvedValue(false);
  const forward = jest.spyOn(globalThis, "fetch");
  try {
    const response = await POST(
      new NextRequest("https://app.simplepost.social/api/v1/video/depth", {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: "photo",
      }),
    );
    expect(response.status).toBe(403);
    expect(hasFeature).toHaveBeenCalledWith("ordinary", Feature.VIDEO_EDITOR);
    expect(forward).not.toHaveBeenCalled();
  } finally {
    forward.mockRestore();
  }
});
