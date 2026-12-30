/** @jest-environment node */
import { createHmac } from "node:crypto";

import { GET, POST } from "@/app/api/webhooks/instagram/route";
import { POST as telegram } from "@/app/api/webhooks/telegram/mentions/[accountId]/route";
import { matchInstagramComment, receiveInstagramMention, receiveTelegramMention } from "@/lib/social/activity";
import { receiveStories } from "@/lib/social/story-replies";

jest.mock("@/lib/social/activity", () => ({
  matchInstagramComment: jest.fn(),
  receiveInstagramMention: jest.fn(),
  receiveTelegramMention: jest.fn(),
}));
jest.mock("@/lib/oauth/config", () => ({
  getPlatformOAuthConfig: (platform: string) => ({
    clientId: platform,
    clientSecret: platform === "facebook" ? "test-app-secret" : "test-instagram-secret",
  }),
}));
jest.mock("@/lib/social/story-replies", () => ({
  ...jest.requireActual("@/lib/social/story-replies"),
  receiveStories: jest.fn(),
}));

const base = "https://example.test/mentions";
const previous = {
  verify: process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN,
  telegram: process.env.TELEGRAM_MENTION_WEBHOOK_SECRET,
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN = "test-verify";
  process.env.TELEGRAM_MENTION_WEBHOOK_SECRET = "test-relay-secret";
});

afterAll(() => {
  for (const [key, value] of Object.entries({
    INSTAGRAM_WEBHOOK_VERIFY_TOKEN: previous.verify,
    TELEGRAM_MENTION_WEBHOOK_SECRET: previous.telegram,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

it("validates the callback challenge and authenticates the unchanged Meta payload", async () => {
  expect(
    await GET(new Request(base + "?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=abc")).text(),
  ).toBe("abc");
  expect(GET(new Request(base + "?hub.mode=subscribe&hub.challenge=abc")).status).toBe(403);
  const body = JSON.stringify({
    object: "instagram",
    entry: [
      {
        id: "123",
        changes: [
          { field: "mentions", value: { media_id: "500", comment_id: "501" } },
          { field: "comments", value: { media_id: "999" } },
        ],
      },
    ],
  });
  const headers = {
    "x-hub-signature-256": "sha256=" + createHmac("sha256", "test-app-secret").update(body).digest("hex"),
  };
  await expect(POST(new Request(base, { method: "POST", headers, body: body + " " }))).resolves.toMatchObject({
    status: 403,
  });
  expect(receiveInstagramMention).not.toHaveBeenCalled();
  await expect(POST(new Request(base, { method: "POST", headers, body }))).resolves.toMatchObject({ status: 200 });
  expect(receiveInstagramMention).toHaveBeenCalledTimes(1);
  expect(receiveInstagramMention).toHaveBeenCalledWith("123", "500", "501");
});

it("dispatches only top-level comments signed by Instagram and mentions signed by Facebook", async () => {
  const payload = {
    object: "instagram",
    entry: [
      { id: "bad id", changes: [{ field: "mentions", value: { media_id: "1" } }] },
      { id: "123", changes: [{ field: "mentions", value: { media_id: "500" } }] },
      {
        id: "123",
        changes: [
          { field: "comments", value: { id: "502", media: { id: "500" }, text: " palette " } },
          { field: "comments", value: { id: "503", media: { id: "500" }, text: "palette", parent_id: "502" } },
        ],
      },
      { id: "123", messaging: [{ message: { mid: "m" } }] },
    ],
  };
  const body = JSON.stringify(payload);
  const send = (secret: string) =>
    POST(
      new Request(base, {
        method: "POST",
        headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(body).digest("hex") },
        body,
      }),
    );
  await expect(send("test-instagram-secret")).resolves.toMatchObject({ status: 200 });
  expect(receiveStories).toHaveBeenLastCalledWith(payload, { direct: true, page: false });
  expect(receiveInstagramMention).not.toHaveBeenCalled();
  expect(matchInstagramComment).toHaveBeenCalledWith("123", "500", "502", "palette");
  await expect(send("test-app-secret")).resolves.toMatchObject({ status: 200 });
  expect(matchInstagramComment).toHaveBeenCalledTimes(1);
  expect(receiveStories).toHaveBeenLastCalledWith(payload, { direct: false, page: true });
  expect(receiveInstagramMention).toHaveBeenCalledTimes(1);
  expect(receiveInstagramMention).toHaveBeenCalledWith("123", "500", undefined);
});

it("rejects a Telegram relay token when reused for another connection", async () => {
  const headers = {
    "x-telegram-bot-api-secret-token": createHmac("sha256", "test-relay-secret")
      .update("telegram-mentions:first")
      .digest("hex"),
  };
  const request = () => new Request(base, { method: "POST", headers, body: "{}" });
  await expect(telegram(request(), { params: Promise.resolve({ accountId: "second" }) })).resolves.toMatchObject({
    status: 403,
  });
  expect(receiveTelegramMention).not.toHaveBeenCalled();
  await expect(telegram(request(), { params: Promise.resolve({ accountId: "first" }) })).resolves.toMatchObject({
    status: 200,
  });
  expect(receiveTelegramMention).toHaveBeenCalledWith("first", {});
});
