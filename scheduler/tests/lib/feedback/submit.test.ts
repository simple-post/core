/* eslint-disable unicorn/no-await-expression-member -- response assertions read awaited results. */
import { NextRequest } from "next/server";

import { POST as shownRoute } from "@/app/api/v1/feedback/prompts/[key]/shown/route";
import { GET as promptsRoute } from "@/app/api/v1/feedback/prompts/route";
import { POST as submitRoute } from "@/app/api/v1/feedback/route";
import { notifyOperatorOfFeedback, formatFeedbackNotification } from "@/lib/feedback/notify";
import { cleanFeedbackText, submitFeedbackSchema } from "@/lib/feedback/schemas";
import { canShow, FEEDBACK_SUBMIT_LIMIT, submitAgentFeedback, MCP_FEEDBACK_SUBMIT_LIMIT } from "@/lib/feedback/store";
import { sendTelegramOperatorAlert } from "@/lib/logger/telegram";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: jest.fn() }));
jest.mock("@/lib/logger/telegram", () => ({ sendTelegramOperatorAlert: jest.fn() }));
jest.mock("@/lib/prisma", () => {
  const prisma = {
    feedback: { count: jest.fn(), create: jest.fn() },
    feedbackPromptState: { upsert: jest.fn(), findUnique: jest.fn() },
    user: { findUnique: jest.fn(), update: jest.fn() },
    post: { count: jest.fn(), findFirst: jest.fn() },
    $transaction: jest.fn(),
  };
  return { prisma };
});

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: "user-1" } } as never);
  jest.mocked(prisma.feedback.count).mockResolvedValue(0);
  jest.mocked(prisma.feedback.create).mockResolvedValue({ id: "fb-1", createdAt: new Date() } as never);
});

const send = (body: unknown) =>
  submitRoute(
    new NextRequest("http://localhost:3000/api/v1/feedback", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

it("strips control characters and caps comments at 600 characters", () => {
  expect(cleanFeedbackText("  hi\u0000 there\u0007\r\nnext‮ line\t ok ")).toBe("hi there\nnext line\t ok");
  expect(
    submitFeedbackSchema.safeParse({ promptKey: "planning_view", rating: "BAD", comment: "x".repeat(601) }).success,
  ).toBe(false);
  expect(
    submitFeedbackSchema.parse({ promptKey: "planning_view", rating: "BAD", comment: `${"x".repeat(600)}\u0000` })
      .comment,
  ).toHaveLength(600);
});

it("validates submissions and drops unknown context such as post content", async () => {
  for (const body of [
    "{",
    {},
    { rating: "GOOD" },
    { promptKey: "nope", rating: "GOOD" },
    { promptKey: "planning_view", rating: "MEH" },
    { promptKey: "planning_view" },
    { promptKey: "planning_view", rating: "BAD", issues: ["<script>"] },
    { source: "mcp", category: "bug", comment: "hi" },
  ])
    expect((await send(body)).status).toBe(400);
  expect(prisma.feedback.create).not.toHaveBeenCalled();

  const response = await send({
    promptKey: "first_publish_result",
    rating: "BAD",
    issues: ["media", "media", "other"],
    comment: "Cropped\u0000",
    context: { platform: "instagram", clientPlatform: "web", postContent: "secret draft", screen: "/" },
  });
  expect(response.status).toBe(201);
  const data = jest.mocked(prisma.feedback.create).mock.calls[0][0].data;
  expect(data).toMatchObject({
    userId: "user-1",
    source: "in_app_prompt",
    promptKey: "first_publish_result",
    rating: "BAD",
    issues: ["media", "other"],
    comment: "Cropped",
  });
  expect(data.context).toEqual({ platform: "instagram", clientPlatform: "web", screen: "/" });
  // The prompt is now answered, so it never comes back.
  expect(prisma.feedbackPromptState.upsert).toHaveBeenCalledWith(
    expect.objectContaining({ update: { answeredAt: expect.any(Date) } }),
  );
});

it("accepts a support-form message without a prompt", async () => {
  expect((await send({ source: "support_form", category: "idea", comment: "Mastodon please" })).status).toBe(201);
  expect(prisma.feedbackPromptState.upsert).not.toHaveBeenCalled();
});

it(`limits web and app submissions to ${FEEDBACK_SUBMIT_LIMIT} per hour per user`, async () => {
  jest.mocked(prisma.feedback.count).mockResolvedValue(FEEDBACK_SUBMIT_LIMIT);
  const response = await send({ promptKey: "planning_view", rating: "GOOD" });
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({ code: "RATE_LIMITED" });
  expect(prisma.feedback.count).toHaveBeenCalledWith({
    where: { userId: "user-1", createdAt: { gt: expect.any(Date) }, source: { not: "mcp" } },
  });
  expect(prisma.feedback.create).not.toHaveBeenCalled();
});

it(`limits agent feedback to ${MCP_FEEDBACK_SUBMIT_LIMIT} per hour and keeps post content opt-in`, async () => {
  await submitAgentFeedback("user-1", { category: "bug", message: "Upload failed twice", context: { tool: "x" } });
  expect(jest.mocked(prisma.feedback.create).mock.calls[0][0].data.context).toEqual({
    tool: "x",
    clientPlatform: "agent",
  });
  await submitAgentFeedback("user-1", { category: "bug", message: "m", postContent: "Hello" });
  expect(jest.mocked(prisma.feedback.create).mock.calls[1][0].data.context).toMatchObject({
    postContent: "Hello",
    contentShared: true,
  });
  jest.mocked(prisma.feedback.count).mockResolvedValue(MCP_FEEDBACK_SUBMIT_LIMIT);
  await expect(submitAgentFeedback("user-1", { category: "idea", message: "m" })).rejects.toMatchObject({
    statusCode: 429,
  });
  expect(prisma.feedback.count).toHaveBeenLastCalledWith({
    where: { userId: "user-1", createdAt: { gt: expect.any(Date) }, source: "mcp" },
  });
});

it("never sends operator alerts from tests and leaves post content out of the message", () => {
  notifyOperatorOfFeedback({ id: "fb", source: "mcp", comment: "hi" });
  expect(sendTelegramOperatorAlert).not.toHaveBeenCalled();
  const text = formatFeedbackNotification({
    id: "fb",
    source: "mcp",
    category: "missing_feature",
    comment: "Please add Mastodon",
    context: { platform: "mastodon", postContent: "private draft" },
  });
  expect(text).toContain("Please add Mastodon");
  expect(text).toContain("platform=mastodon");
  expect(text).not.toContain("private draft");
});

describe("prompt eligibility API", () => {
  const user = { createdAt: new Date(Date.now() - 30 * 86_400_000), lastFeedbackPromptAt: null };
  const get = (query: string) =>
    promptsRoute(new NextRequest(`http://localhost:3000/api/v1/feedback/prompts?${query}`));

  it("returns the first eligible prompt the screen can host", async () => {
    jest.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    jest.mocked(prisma.feedbackPromptState.findUnique).mockResolvedValue(null);
    jest.mocked(prisma.post.findFirst).mockResolvedValue(null);
    jest.mocked(prisma.post.count).mockResolvedValue(1);
    const response = await get("keys=first_publish_result,first_post_scheduled,planning_view&moment=post_scheduled");
    expect(await response.json()).toMatchObject({
      prompt: { key: "first_post_scheduled", issues: expect.arrayContaining(["time_zones", "other"]) },
    });
    // Without the composer's success moment the first-schedule question waits.
    expect(await (await get("keys=first_post_scheduled")).json()).toEqual({ prompt: null });
    expect((await get("keys=unknown")).status).toBe(400);
  });

  it("names the platform of the first published post on a later visit", async () => {
    jest.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    jest.mocked(prisma.feedbackPromptState.findUnique).mockResolvedValue(null);
    jest.mocked(prisma.post.findFirst).mockResolvedValue({
      publishedAt: new Date(Date.now() - 3_600_000),
      accounts: [{ platform: "instagram" }],
    } as never);
    await expect(canShow("user-1", "first_publish_result")).resolves.toEqual({
      eligible: true,
      params: { platform: "Instagram" },
    });
    jest.mocked(prisma.post.findFirst).mockResolvedValue({
      publishedAt: new Date(Date.now() - 60_000),
      accounts: [{ platform: "instagram" }],
    } as never);
    await expect(canShow("user-1", "first_publish_result")).resolves.toMatchObject({ reason: "no_trigger" });
  });

  it("records shown prompts against the weekly cooldown, except the failure report", async () => {
    const shown = (key: string) =>
      shownRoute(new NextRequest(`http://localhost:3000/x`, { method: "POST" }), { params: Promise.resolve({ key }) });
    jest.mocked(prisma.$transaction).mockResolvedValue([] as never);
    expect((await shown("planning_view")).status).toBe(200);
    expect(jest.mocked(prisma.$transaction).mock.calls[0][0]).toHaveLength(2);
    expect((await shown("publish_failed")).status).toBe(200);
    expect(jest.mocked(prisma.$transaction).mock.calls[1][0]).toHaveLength(1);
    expect((await shown("nope")).status).toBe(400);
  });
});
