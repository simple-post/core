import path from "node:path";

import {
  DiscordPublisher,
  PostErrorType,
  verifyDiscordConnection,
  likeSocialItem,
  listSocialPostComments,
  replyToSocialComment,
  post,
} from "../src";

const channelId = "111111111111111111";
const guildId = "222222222222222222";
const root = "333333333333333333";
const replyId = "444444444444444444";
// eslint-disable-next-line unicorn/prefer-module -- Jest runs these tests as CommonJS.
const fixture = path.join(__dirname, "fixtures", "portrait.mp4");
const credentials = { channelId, botToken: "test.bot.token" };
const options = { discord: { credentials } };
const account = {
  accountId: "saved",
  platform: "discord",
  platformAccountId: channelId,
  accessToken: credentials.botToken,
  credentials: { guildId },
};
const channel = { id: channelId, guild_id: guildId, type: 0, name: "news" };
const message = { id: root, channel_id: channelId };
const target = { nativeId: replyId, nativePostId: root, body: "hello", canReply: true };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

describe("Discord channel", () => {
  let request: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    request = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
  });
  afterEach(() => {
    request.mockRestore();
  });

  it("refuses draft and private delivery settings before contacting the provider", async () => {
    for (const setting of [
      { privacyStatus: "private" },
      { published: false },
      { publishMode: "draft" },
      { publishAt: "2030-01-01" },
    ]) {
      const result = await post({
        platforms: ["discord"],
        content: { text: "Restricted post" },
        options: { discord: { ...options.discord, ...setting } },
      });
      expect(result.get("discord")?.error).toBe("INVALID_CONTENT");
    }
    expect(request).not.toHaveBeenCalled();
  });
  it("uploads the inspected local file as multipart without a storage service", async () => {
    request.mockResolvedValueOnce(json(channel)).mockResolvedValueOnce(json(message));
    const result = await post({
      platforms: ["discord"],
      content: { media: [{ type: "video", path: fixture }] },
      options,
    });
    expect(result.get("discord")).toMatchObject({ id: root });
    const form = request.mock.calls[1][1]?.body as FormData;
    expect(form.get("files[0]")).toMatchObject({ name: "attachment-0.mp4", type: "video/mp4" });
    expect(JSON.parse(String(form.get("payload_json")))).toMatchObject({
      attachments: [{ id: 0, filename: "attachment-0.mp4" }],
    });
  });
  it("only accepts bot identities and server text or announcement channels", async () => {
    request.mockResolvedValueOnce(json({ id: root, username: "app", bot: true })).mockResolvedValueOnce(json(channel));
    await expect(verifyDiscordConnection(credentials)).resolves.toEqual({
      id: channelId,
      displayName: "#news · app",
      username: "app",
      metadata: { guildId, botId: root },
    });
    request
      .mockResolvedValueOnce(json({ id: root, bot: true, username: "app" }))
      .mockResolvedValueOnce(json({ ...channel, type: 1 }));
    await expect(verifyDiscordConnection(credentials)).rejects.toThrow("server text");
  });

  it("publishes to the selected channel without pings, retaining large IDs exactly", async () => {
    request.mockResolvedValueOnce(json(channel)).mockResolvedValueOnce(json(message));
    const result = await post({ content: { text: "Hello @everyone" }, platforms: ["discord"], options });
    expect(result.get("discord")).toMatchObject({
      id: root,
      url: `https://discord.com/channels/${guildId}/${channelId}/${root}`,
      error: PostErrorType.NO_ERROR,
    });
    expect(request).toHaveBeenLastCalledWith(
      `https://discord.com/api/v10/channels/${channelId}/messages`,
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        headers: expect.objectContaining({ Authorization: "Bot test.bot.token" }),
        body: JSON.stringify({ content: "Hello @everyone", allowed_mentions: { parse: [], replied_user: false } }),
      }),
    );
    expect(DiscordPublisher.validate({ text: "a".repeat(2001) }).isValid).toBe(false);
    expect(
      DiscordPublisher.validate({ media: [{ type: "image", path: "fixture", size: 10 * 1024 * 1024 + 1 }] }).isValid,
    ).toBe(false);
  });

  it("maps reactions and server counts without inventing post views", async () => {
    const publisher = new DiscordPublisher(options);
    request.mockResolvedValueOnce(json({ ...message, reactions: [{ count: 4 }, { count: 3 }] }));
    await expect(publisher.getPostAnalytics([{ postId: root }])).resolves.toMatchObject({
      results: [{ metrics: { likes: 7 }, platformMetrics: { reactions: 7 } }],
    });
    request
      .mockResolvedValueOnce(json(channel))
      .mockResolvedValueOnce(json({ id: guildId, approximate_member_count: 200, approximate_presence_count: 11 }));
    await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({
      metrics: { followers: 200 },
      platformMetrics: { approximate_presence_count: 11 },
    });
    request.mockResolvedValueOnce(json({ message: "test.bot.token" }, 429));
    const response = await publisher.getPostAnalytics([{ postId: root }]);
    expect(response.results[0].status).toBe("rate_limited");
    expect(JSON.stringify(response)).not.toContain(credentials.botToken);
  });

  it("paginates using raw snowflakes but only exposes replies to the tracked message", async () => {
    const direct = {
      id: replyId,
      channel_id: channelId,
      type: 19,
      message_reference: { message_id: root },
      author: { username: "Alice" },
      content: "hello",
    };
    request.mockResolvedValueOnce(
      json([
        {
          ...direct,
          id: "555555555555555555",
          message_reference: { message_id: replyId },
          content: "another conversation",
        },
        direct,
      ]),
    );
    const result = await listSocialPostComments(account, { nativePostId: root }, { limit: 2 });
    expect(result).toMatchObject({
      ok: true,
      data: { data: [{ nativeId: replyId, body: "hello" }], nextCursor: replyId },
    });
    expect(JSON.stringify(result)).not.toContain("another conversation");
    request.mockResolvedValueOnce(json([message]));
    await expect(listSocialPostComments(account, { nativePostId: root }, { cursor: replyId })).resolves.toMatchObject({
      ok: true,
      data: { data: [] },
    });
    expect(request).toHaveBeenLastCalledWith(expect.stringContaining("before=" + replyId), expect.anything());
    await expect(listSocialPostComments(account, { nativePostId: root }, { cursor: "../me" })).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("requires a live reply target, suppresses mentions and never retries an uncertain write", async () => {
    request.mockResolvedValueOnce(json({ ...message, id: "666666666666666666" }));
    await expect(replyToSocialComment({ account, target, text: "Thanks!" })).resolves.toMatchObject({ ok: true });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
      message_reference: { message_id: replyId, fail_if_not_exists: true },
      allowed_mentions: { parse: [], replied_user: false },
    });
    request.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(likeSocialItem({ account, target })).resolves.toEqual({ ok: true, data: { liked: true } });
    await expect(replyToSocialComment({ account, target, text: "Hello" })).resolves.toMatchObject({
      ok: false,
      error: { code: "uncertain" },
    });
    expect(request).toHaveBeenCalledTimes(3);
  });
});

it("keeps the Discord bot token out of serialized publisher objects", () => {
  expect(JSON.stringify(new DiscordPublisher(options))).not.toContain(credentials.botToken);
});
