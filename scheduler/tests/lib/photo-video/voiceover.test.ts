import { getBillingStatus, lockUserForQuota, type BillingStatus } from "@/lib/billing/subscriptions";
import { generateVideoVoiceover, videoVoiceoverAccess } from "@/lib/photo-video/voiceover";
import { prisma } from "@/lib/prisma";

const mockNarrate = jest.fn();
jest.mock("@/lib/billing/subscriptions", () => ({ getBillingStatus: jest.fn(), lockUserForQuota: jest.fn() }));

const usage = { aggregate: jest.fn(), create: jest.fn(), deleteMany: jest.fn() };
const tx = { videoVoiceoverGeneration: usage };
jest.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
    videoVoiceoverGeneration: { update: jest.fn() },
  },
}));

function billing(planKey = "basic", accessType = "stripe", status = "active"): BillingStatus {
  return { active: true, accessType, plan: { key: planKey }, subscription: { status } } as BillingStatus;
}

const script = { text: "The sun went down.", voice: "marin" } as const;
function mockWav(seconds: number) {
  const wav = Buffer.alloc(44 + Math.round(48_000 * seconds));
  mockNarrate.mockResolvedValue(new Response(new Uint8Array(wav), { headers: { "content-type": "audio/wav" } }));
  return wav;
}
const settle = jest.mocked(prisma.videoVoiceoverGeneration.update);
const priorEnv = process.env;
let workerReady: boolean;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers().setSystemTime(new Date("2026-12-09T12:00:00Z"));
  process.env = { ...priorEnv, VIDEO_DEPTH_URL: "http://video-worker", VIDEO_DEPTH_TOKEN: "test-token" };
  workerReady = true;
  jest.spyOn(globalThis, "fetch").mockImplementation(async (_url, options) => {
    if (options?.method === "POST") return mockNarrate(options);
    return new Response(null, { status: workerReady ? 204 : 503 });
  });
  jest.mocked(getBillingStatus).mockResolvedValue(billing());
  usage.aggregate.mockResolvedValue({ _sum: { seconds: null } });
  usage.create.mockResolvedValue({ id: "generation-id" });
  mockWav(20.25);
});

afterEach(() => {
  jest.useRealTimers();
  process.env = priorEnv;
  jest.restoreAllMocks();
});

it.each([
  ["basic", 60],
  ["advanced", 180],
  ["pro", 360],
])("uses the %s plan's allowance on both editor surfaces", async (plan, monthlyMinutes) => {
  jest.mocked(getBillingStatus).mockResolvedValue(billing(plan));
  const wav = mockWav(20.25);
  await expect(videoVoiceoverAccess("owner")).resolves.toEqual({ monthlyMinutes });

  await expect(generateVideoVoiceover("owner", script, "project-id")).resolves.toEqual({ id: "generation-id", wav });
  expect(lockUserForQuota).toHaveBeenCalledWith(tx, "owner");
  expect(usage.aggregate).toHaveBeenCalledWith({
    where: {
      userId: "owner",
      createdAt: { gte: new Date("2026-12-01T00:00:00Z"), lt: new Date("2027-01-01T00:00:00Z") },
    },
    _sum: { seconds: true },
  });
  expect(usage.create).toHaveBeenCalledWith(
    expect.objectContaining({ data: { userId: "owner", projectId: "project-id", createdAt: new Date(), seconds: 60 } }),
  );
  expect(jest.mocked(lockUserForQuota).mock.invocationCallOrder[0]).toBeLessThan(
    usage.aggregate.mock.invocationCallOrder[0],
  );
  expect(usage.create.mock.invocationCallOrder[0]).toBeLessThan(mockNarrate.mock.invocationCallOrder[0]);

  expect(settle).toHaveBeenCalledWith({ where: { id: "generation-id" }, data: { seconds: 21 } });
  usage.aggregate.mockResolvedValue({ _sum: { seconds: monthlyMinutes * 60 } });
  await expect(generateVideoVoiceover("owner", script)).rejects.toMatchObject({ statusCode: 429 });
  expect(mockNarrate).toHaveBeenCalledTimes(1);
});

it("lets customers use their last seconds and caps the worker at that reservation", async () => {
  usage.aggregate.mockResolvedValue({ _sum: { seconds: 60 * 60 - 7 } });
  const wav = mockWav(5.5);
  await expect(generateVideoVoiceover("owner", script)).resolves.toEqual({ id: "generation-id", wav });
  expect(usage.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ seconds: 7 }) }));
  expect(mockNarrate).toHaveBeenCalledWith(
    expect.objectContaining({ headers: expect.objectContaining({ "x-voiceover-max-seconds": "7" }) }),
  );
  expect(settle).toHaveBeenCalledWith({ where: { id: "generation-id" }, data: { seconds: 6 } });
});

it.each([
  billing("trial", "trial"),
  billing("pro", "complimentary"),
  billing("pro", "stripe", "trialing"),
  billing("pro", "self_hosted"),
  billing("pro", "stripe", "past_due"),
  billing("unknown"),
])("keeps narration off without an active paid plan", async (status) => {
  jest.mocked(getBillingStatus).mockResolvedValue(status);
  await expect(videoVoiceoverAccess("owner")).resolves.toEqual({ monthlyMinutes: 0 });
  await expect(generateVideoVoiceover("owner", script)).rejects.toMatchObject({ statusCode: 402 });
  expect(usage.create).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(mockNarrate).not.toHaveBeenCalled();
});

it("reserves no usage if the provider key has not been configured", async () => {
  workerReady = false;
  await expect(videoVoiceoverAccess("owner")).resolves.toEqual({ monthlyMinutes: 0 });
  await expect(generateVideoVoiceover("owner", script)).rejects.toMatchObject({ statusCode: 503 });
  expect(usage.create).not.toHaveBeenCalled();
  expect(mockNarrate).not.toHaveBeenCalled();
});

it("returns a safe error for a failed provider attempt", async () => {
  mockNarrate.mockRejectedValue(new Error("Provider details"));
  await expect(generateVideoVoiceover("owner", script)).rejects.toMatchObject({
    statusCode: 502,
    message: "Could not generate the voiceover. Try again shortly.",
  });
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  expect(usage.create).toHaveBeenCalledTimes(1);
  expect(settle).not.toHaveBeenCalled();
});
