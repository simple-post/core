import { NextRequest } from "next/server";

import { Feature } from "@prisma/client";

import { GET, POST } from "@/app/api/v1/video/voiceover/route";
import { hasFeature } from "@/lib/features";
import { requireAuth } from "@/lib/middleware/auth";
import { hasAllowedOrigin } from "@/lib/middleware/origin";
import { generateVideoVoiceover, videoVoiceoverAccess } from "@/lib/photo-video/voiceover";
import { PaymentRequiredError } from "@/lib/utils/errors";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));
jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/middleware/origin", () => ({ hasAllowedOrigin: jest.fn() }));
jest.mock("@/lib/photo-video/voiceover", () => ({
  generateVideoVoiceover: jest.fn(),
  videoVoiceoverAccess: jest.fn(),
}));

const url = "https://app.simplepost.social/api/v1/video/voiceover";
const script = { text: "A sunny morning.", voice: "cedar" };
const submit = (body: unknown) => POST(new NextRequest(url, { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "owner" } } as never);
  jest.mocked(hasFeature).mockResolvedValue(true);
  jest.mocked(hasAllowedOrigin).mockReturnValue(true);
});

it("returns the web editor's allowance and serves the WAV from the authenticated endpoint", async () => {
  const wav = Buffer.alloc(64);
  jest.mocked(generateVideoVoiceover).mockResolvedValue({ id: "take-1", wav });
  jest.mocked(videoVoiceoverAccess).mockResolvedValue({ monthlyMinutes: 180 });
  const access = await GET(new NextRequest(url));
  expect(await access.json()).toEqual({ monthlyMinutes: 180 });

  const audio = await submit(script);
  expect(audio.status).toBe(200);
  expect(audio.headers.get("content-type")).toBe("audio/wav");
  expect(audio.headers.get("cache-control")).toBe("private, no-store");
  expect(Buffer.from(await audio.arrayBuffer())).toEqual(wav);
  expect(generateVideoVoiceover).toHaveBeenCalledWith("owner", script);
});

it("rejects cross-origin calls, accounts without the feature grant, and oversized scripts", async () => {
  jest.mocked(hasAllowedOrigin).mockReturnValueOnce(false);
  const crossOrigin = await submit(script);
  expect(crossOrigin.status).toBe(403);
  jest.mocked(hasFeature).mockResolvedValueOnce(false);
  const missingFeature = await submit(script);
  expect(missingFeature.status).toBe(403);
  expect(hasFeature).toHaveBeenCalledWith("owner", Feature.VIDEO_EDITOR);
  const tooLarge = await submit({ ...script, text: "x".repeat(17_000) });
  expect(tooLarge.status).toBe(400);
  expect(generateVideoVoiceover).not.toHaveBeenCalled();
});

it("preserves the paid-plan denial from the shared generation service", async () => {
  jest
    .mocked(generateVideoVoiceover)
    .mockRejectedValue(new PaymentRequiredError("AI voiceover is available on paid plans."));
  const free = await submit(script);
  expect(free.status).toBe(402);
});
