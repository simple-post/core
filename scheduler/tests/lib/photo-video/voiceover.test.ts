import { getBillingStatus, lockUserForQuota, type BillingStatus } from "@/lib/billing/subscriptions";
import { generateVideoVoiceover, videoVoiceoverAccess } from "@/lib/photo-video/voiceover";
import { prisma } from "@/lib/prisma";

const mockNarrate = jest.fn();
jest.mock("@/lib/billing/subscriptions", () => ({ getBillingStatus: jest.fn(), lockUserForQuota: jest.fn() }));

const usage = { count: jest.fn(), create: jest.fn(), deleteMany: jest.fn() };
const tx = { videoVoiceoverGeneration: usage };
jest.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  },
}));

function billing(planKey = "basic", accessType = "stripe", status = "active"): BillingStatus {
  return { active: true, accessType, plan: { key: planKey }, subscription: { status } } as BillingStatus;
}

const script = { text: "The sun went down.", voice: "marin" } as const;
const wav = Buffer.alloc(64);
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
  usage.count.mockResolvedValue(0);
  usage.create.mockResolvedValue({ id: "generation-id" });
  mockNarrate.mockResolvedValue(new Response(new Uint8Array(wav), { headers: { "content-type": "audio/wav" } }));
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
])("uses the %s plan's allowance on both editor surfaces", async (plan, limit) => {
  jest.mocked(getBillingStatus).mockResolvedValue(billing(plan));
  usage.count.mockResolvedValue(limit - 1);
  await expect(videoVoiceoverAccess("owner")).resolves.toEqual({ limit });

  await expect(generateVideoVoiceover("owner", script, "project-id")).resolves.toEqual({ id: "generation-id", wav });
  expect(lockUserForQuota).toHaveBeenCalledWith(tx, "owner");
  expect(usage.count).toHaveBeenCalledWith({
    where: {
      userId: "owner",
      createdAt: { gte: new Date("2026-12-01T00:00:00Z"), lt: new Date("2027-01-01T00:00:00Z") },
    },
  });
  expect(usage.create).toHaveBeenCalledWith(
    expect.objectContaining({ data: { userId: "owner", projectId: "project-id", createdAt: new Date() } }),
  );
  expect(jest.mocked(lockUserForQuota).mock.invocationCallOrder[0]).toBeLessThan(
    usage.count.mock.invocationCallOrder[0],
  );
  expect(usage.create.mock.invocationCallOrder[0]).toBeLessThan(mockNarrate.mock.invocationCallOrder[0]);

  usage.count.mockResolvedValue(limit);
  await expect(generateVideoVoiceover("owner", script)).rejects.toMatchObject({ statusCode: 429 });
  expect(mockNarrate).toHaveBeenCalledTimes(1);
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
  await expect(videoVoiceoverAccess("owner")).resolves.toEqual({ limit: 0 });
  await expect(generateVideoVoiceover("owner", script)).rejects.toMatchObject({ statusCode: 402 });
  expect(usage.create).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(mockNarrate).not.toHaveBeenCalled();
});

it("reserves no usage if the provider key has not been configured", async () => {
  workerReady = false;
  await expect(videoVoiceoverAccess("owner")).resolves.toEqual({ limit: 0 });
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
});
