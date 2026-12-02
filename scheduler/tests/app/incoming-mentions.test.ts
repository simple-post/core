/** @jest-environment node */
import { createHmac } from "node:crypto";

import { GET, POST } from "@/app/api/webhooks/instagram/mentions/route";
import { POST as telegram } from "@/app/api/webhooks/telegram/mentions/[accountId]/route";
import { receiveInstagramMention, receiveTelegramMention } from "@/lib/social/activity";

jest.mock("@/lib/social/activity", () => ({ receiveInstagramMention: jest.fn(), receiveTelegramMention: jest.fn() }));

const base = "https://example.test/mentions";
const previous = {
  fb: process.env.FACEBOOK_CLIENT_SECRET,
  verify: process.env.INSTAGRAM_MENTIONS_VERIFY_TOKEN,
  telegram: process.env.TELEGRAM_MENTION_WEBHOOK_SECRET,
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.FACEBOOK_CLIENT_SECRET = "test-app-secret";
  process.env.INSTAGRAM_MENTIONS_VERIFY_TOKEN = "test-verify";
  process.env.TELEGRAM_MENTION_WEBHOOK_SECRET = "test-relay-secret";
});

afterAll(() => {
  for (const [key, value] of Object.entries({
    FACEBOOK_CLIENT_SECRET: previous.fb,
    INSTAGRAM_MENTIONS_VERIFY_TOKEN: previous.verify,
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
  expect((await POST(new Request(base, { method: "POST", headers, body: body + " " }))).status).toBe(403);
  expect(receiveInstagramMention).not.toHaveBeenCalled();
  expect((await POST(new Request(base, { method: "POST", headers, body }))).status).toBe(200);
  expect(receiveInstagramMention).toHaveBeenCalledTimes(1);
  expect(receiveInstagramMention).toHaveBeenCalledWith("123", "500", "501");
});

it("rejects a Telegram relay token when reused for another connection", async () => {
  const headers = {
    "x-telegram-bot-api-secret-token": createHmac("sha256", "test-relay-secret")
      .update("telegram-mentions:first")
      .digest("hex"),
  };
  const request = () => new Request(base, { method: "POST", headers, body: "{}" });
  expect((await telegram(request(), { params: Promise.resolve({ accountId: "second" }) })).status).toBe(403);
  expect(receiveTelegramMention).not.toHaveBeenCalled();
  expect((await telegram(request(), { params: Promise.resolve({ accountId: "first" }) })).status).toBe(200);
  expect(receiveTelegramMention).toHaveBeenCalledWith("first", {});
});
