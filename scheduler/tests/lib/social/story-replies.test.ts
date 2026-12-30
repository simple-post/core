import { createHmac } from "node:crypto";

import { GET, POST } from "@/app/api/webhooks/instagram/route";
import { authLogger } from "@/lib/logger";
import { enabledInboxScopes } from "@/lib/social/permissions";
import {
  sendStoryReply,
  validateStoryTarget,
  subscribeStories,
  subscribe,
  parseStoryEvent,
  validSignature,
} from "@/lib/social/story-replies";

jest.mock("@/lib/oauth/config", () => ({
  getPlatformOAuthConfig: (platform: string) => ({ clientId: platform, clientSecret: platform }),
}));
jest.mock("@/lib/feature-platforms", () => ({ hasPlatformFeature: async () => true }));
let mockEngaged = true;
jest.mock("@/lib/engagement", () => ({ hasEngagement: async () => mockEngaged }));

const event = {
  sender: { id: "11" },
  recipient: { id: "22" },
  timestamp: Date.now(),
  message: { mid: "m", text: "hello", reply_to: { story: { id: "33" } } },
};
it("ignores ordinary DMs, echoes, and stale events", () => {
  expect(parseStoryEvent(event)).toMatchObject({ story: "33", sender: "11", body: "hello" });
  for (const message of [
    { ...event.message, reply_to: undefined },
    { ...event.message, is_echo: true },
  ])
    expect(parseStoryEvent({ ...event, message })).toBeUndefined();
  expect(parseStoryEvent(event, event.timestamp + 86_400_000)).toBeUndefined();
});
it("authenticates exact bytes", () => {
  const raw = Buffer.from("data");
  const mac = "sha256=" + createHmac("sha256", "test").update(raw).digest("hex");
  expect(validSignature(raw, mac, "test")).toBe(true);
  expect(validSignature(Buffer.from("other"), mac, "test")).toBe(false);
});

it("rejects missing permissions and malformed recipients before delivery", () => {
  const account = { platformAccountId: "123", accessToken: "fixture" };
  expect(() => validateStoryTarget(account, "42")).toThrow("Reconnect");
  expect(() => validateStoryTarget({ ...account, scope: "instagram_business_manage_messages" }, "bad")).toThrow(
    "recipient",
  );
});
it("treats a definitive rejection differently from unknown delivery", async () => {
  const account = { platformAccountId: "123", accessToken: "fixture", scope: "instagram_business_manage_messages" };
  const request = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  try {
    await expect(sendStoryReply(account, "42", "hi")).resolves.toMatchObject({
      ok: false,
      error: { code: "permission_required" },
    });
    await expect(sendStoryReply(account, "42", "hi")).rejects.toThrow("Check Instagram");
    await subscribeStories("123", "fixture", true, "user", "instagram_manage_messages");
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    request.mockRestore();
  }
});

describe("enabled Story webhooks", () => {
  beforeEach(() => {
    jest.replaceProperty(process, "env", {
      ...process.env,
      INSTAGRAM_STORY_REPLIES: "true",
      INSTAGRAM_WEBHOOK_VERIFY_TOKEN: "verify",
    });
  });
  afterEach(() => jest.restoreAllMocks());
  it("requires a challenge and authenticates before parsing the payload", async () => {
    const url = "https://app.test/?hub.mode=subscribe&hub.verify_token=verify";
    expect(GET(new Request(url)).status).toBe(403);
    expect(await GET(new Request(url + "&hub.challenge=abc")).text()).toBe("abc");
    const signature = "sha256=" + createHmac("sha256", "instagram").update("{").digest("hex");
    const post = (sig: string) =>
      POST(new Request(url, { method: "POST", body: "{", headers: { "x-hub-signature-256": sig } }));
    const invalid = await post("bad");
    expect(invalid.status).toBe(403);
    const malformed = await post(signature);
    expect(malformed.status).toBe(400);
  });
  it("stops reading oversized payloads", async () => {
    const response = await POST(new Request("https://app.test/", { method: "POST", body: "x".repeat(1_000_001) }));
    expect(response.status).toBe(413);
  });
  it("keeps Story replies off when only the shared webhook is configured", async () => {
    expect(enabledInboxScopes("instagram", undefined, ["instagram"])).toContain("instagram_business_manage_messages");
    expect(enabledInboxScopes("instagram")).not.toContain("instagram_business_manage_messages");
    delete process.env.INSTAGRAM_STORY_REPLIES;
    expect(enabledInboxScopes("instagram", undefined, ["instagram"])).not.toContain(
      "instagram_business_manage_messages",
    );
    const request = jest.spyOn(globalThis, "fetch");
    await subscribeStories("123", "fixture", true, "user", "instagram_manage_messages pages_manage_metadata");
    expect(request).not.toHaveBeenCalled();
  });
  it("adds comment delivery on explicit opt-in while preserving the private messaging subscription", async () => {
    const request = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ data: [{ id: "instagram", subscribed_fields: ["messages"] }] }))
      .mockResolvedValueOnce(Response.json({ success: true }));
    await expect(subscribe("123", "fixture", false, "comments")).resolves.toBe(true);
    expect(String(request.mock.calls[1][1]?.body)).toBe("subscribed_fields=messages%2Ccomments");
  });
  it("installs the Page app with feed only after metadata access, without requesting Messenger", async () => {
    const request = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({ data: [{ id: "instagram", subscribed_fields: ["messages", "mentions"] }] }),
      )
      .mockResolvedValueOnce(Response.json({ success: true }));
    await subscribeStories("123", "fixture", true, "user", "instagram_manage_messages");
    expect(request).not.toHaveBeenCalled();
    await subscribeStories("123", "fixture", true, "user", "instagram_manage_messages pages_manage_metadata");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toBe("https://graph.facebook.com/v25.0/me/subscribed_apps");
    expect(String(request.mock.calls[1][1]?.body)).toBe("subscribed_fields=feed");
  });
  it.each(["feed", "mention"])("reuses an existing Page subscription to %s without changing fields", async (field) => {
    const request = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ data: [{ id: "facebook", subscribed_fields: [field] }] }));
    await subscribeStories("123", "fixture", true, "user", "instagram_manage_messages pages_manage_metadata");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("subscribes direct Instagram Login to messages and retains existing Instagram fields", async () => {
    const request = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ data: [{ id: "instagram", subscribed_fields: ["comments"] }] }))
      .mockResolvedValueOnce(Response.json({ success: true }));
    await subscribeStories("123", "fixture", false, "user", "instagram_business_manage_messages");
    expect(request.mock.calls[1][0]).toBe("https://graph.instagram.com/v25.0/123/subscribed_apps");
    expect(String(request.mock.calls[1][1]?.body)).toBe("subscribed_fields=comments%2Cmessages");
  });
  it("records a denied Page write without logging provider messages or retrying", async () => {
    const warn = jest.spyOn(authLogger, "warn").mockImplementation(() => {});
    const request = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(
        Response.json({ error: { code: 200, error_subcode: 123, message: "sensitive" } }, { status: 403 }),
      );
    await subscribeStories("123", "fixture", true, "user", "instagram_manage_messages pages_manage_metadata");
    expect(request).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      { viaPage: true, phase: "subscribe", status: 403, code: 200, subcode: 123 },
      expect.any(String),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sensitive");
  });
  it("falls back to the default subscription response for an unsupported field projection", async () => {
    const request = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ error: { code: 100 } }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "facebook", subscribed_fields: ["messages", "feed"] }] }));
    await subscribeStories("123", "fixture", true, "user", "instagram_manage_messages pages_manage_metadata");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toBe("https://graph.facebook.com/v25.0/me/subscribed_apps");
    expect(request.mock.calls[1][1]?.method).toBeUndefined();
  });
  it("subscribes nobody without advanced engagement", async () => {
    mockEngaged = false;
    try {
      const request = jest.spyOn(globalThis, "fetch");
      await subscribeStories("123", "fixture", true, "user", "instagram_manage_messages pages_manage_metadata");
      expect(request).not.toHaveBeenCalled();
    } finally {
      mockEngaged = true;
    }
  });
});

it("asks for mention permissions only on platforms with advanced engagement", () => {
  const previous = process.env.SOCIAL_MENTION_PLATFORMS;
  process.env.SOCIAL_MENTION_PLATFORMS = "threads,instagram";
  try {
    expect(enabledInboxScopes("threads")).not.toContain("threads_manage_mentions");
    expect(enabledInboxScopes("threads", "", ["instagram"])).not.toContain("threads_manage_mentions");
    expect(enabledInboxScopes("threads", "", ["threads"])).toContain("threads_manage_mentions");
    expect(enabledInboxScopes("facebook")).not.toContain("instagram_manage_comments");
    expect(enabledInboxScopes("facebook", "", ["instagram"])).toContain("instagram_manage_comments");
  } finally {
    if (previous === undefined) delete process.env.SOCIAL_MENTION_PLATFORMS;
    else process.env.SOCIAL_MENTION_PLATFORMS = previous;
  }
});
