import path from "node:path";

import {
  SlackPublisher,
  PostErrorType,
  verifySlackConnection,
  listSlackChannels,
  likeSocialItem,
  listSocialPostComments,
  replyToSocialComment,
  buildReplyOverlay,
  extractChainStep,
  post,
} from "../src";

const channelId = "C123ABC",
  teamId = "T123ABC",
  botUserId = "U123ABC",
  installerId = "U222ABC";
const botToken = "xoxb-fake-for-unit-tests";
const metadata = { channelId, teamId, botUserId, installerId, isPrivate: false };
const credentials = { botToken, ...metadata };
const options = { slack: { credentials } };
const account = {
  accountId: "saved",
  platform: "slack",
  platformAccountId: "T123ABC:C123ABC:public",
  accessToken: botToken,
  credentials: metadata,
};
const auth = { team: "Acme", url: "https://team.slack.com/", team_id: teamId, user_id: botUserId, bot_id: "B123ABC" };
const channel = {
  id: channelId,
  name: "release",
  is_channel: true,
  is_im: false,
  is_private: false,
  is_shared: false,
  is_archived: false,
  is_member: true,
  num_members: 9,
};
const root = {
  type: "message",
  ts: "1720000000.000001",
  user: botUserId,
  bot_id: auth.bot_id,
  reply_count: 3,
  reactions: [
    { name: "+1", count: 2 },
    { name: "wave", count: 4 },
  ],
};
const reply = {
  type: "message",
  ts: "1720000001.000009",
  thread_ts: root.ts,
  user: installerId,
  text: "A &amp; B",
  reactions: [{ name: "+1", users: [botUserId], count: 1 }],
};
const target = {
  nativeId: channelId + ":" + reply.ts,
  nativePostId: channelId + ":" + root.ts,
  body: "A & B",
  author: { id: installerId },
  canReply: true,
  canLike: true,
};
const thread = { nativePostId: target.nativePostId };
const result = (data: object) => Response.json({ ok: true, ...data });
// eslint-disable-next-line unicorn/prefer-module -- Jest runs as CommonJS.
const fixture = path.join(__dirname, "fixtures", "portrait.mp4");
const sendFile = () =>
  post({ platforms: ["slack"], options, content: { text: "Launch!", media: [{ type: "video", path: fixture }] } });
const posted = "1720000005.000007";

describe("Slack bot channels", () => {
  let request: jest.SpiedFunction<typeof fetch>;
  let overrides: Record<string, (url: URL) => Response>;
  const calls = (name: string) =>
    request.mock.calls.filter(([url]) => new URL(String(url)).pathname === "/api/" + name);
  const payload = (name: string) => JSON.parse(String(calls(name)[0][1]?.body));
  beforeEach(() => {
    overrides = {};
    request = jest.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.origin === "https://files.slack.com") return new Response("OK");
      if (
        url.origin !== "https://slack.com" ||
        new Headers(init?.headers).get("Authorization") !== "Bearer " + botToken ||
        init?.redirect !== "error"
      )
        throw new Error("Untrusted Slack request");
      const name = url.pathname.slice("/api/".length);
      if (overrides[name]) return overrides[name](url);
      switch (name) {
        case "auth.test": {
          return result(auth);
        }
        case "conversations.info": {
          return result({ channel });
        }
        case "users.conversations": {
          return result({ channels: [channel] });
        }
        case "chat.postMessage": {
          const isReply = Boolean(JSON.parse(String(init?.body)).thread_ts);
          return result({
            channel: channelId,
            ts: isReply ? posted : root.ts,
            message: isReply ? { ts: posted, thread_ts: root.ts } : root,
          });
        }
        case "reactions.get": {
          return result({
            type: "message",
            channel: channelId,
            message: url.searchParams.get("timestamp") === root.ts ? root : reply,
          });
        }
        case "files.getUploadURLExternal": {
          return result({ file_id: "F123ABC", upload_url: "https://files.slack.com/upload/v1/test" });
        }
        case "files.completeUploadExternal": {
          return result({ files: [{ id: "F123ABC" }] });
        }
        case "files.info": {
          return result({ file: { id: "F123ABC", shares: { public: { [channelId]: [{ ts: root.ts }] } } } });
        }
        default: {
          throw new Error("Unexpected request");
        }
      }
    });
  });
  afterEach(() => {
    request.mockRestore();
  });
  it("never reveals bot-only private channels, archived channels, DMs or shared spaces", async () => {
    const hidden = { ...channel, id: "G123ABC", name: "secret", is_private: true };
    const both = [
      channel,
      { ...channel, id: "C333333", is_archived: true },
      { ...channel, id: "C444444", is_shared: true },
      { ...channel, id: "G333333", is_mpim: true },
      { ...channel, id: "C555555", shared_team_ids: ["T567ABC"] },
    ];
    overrides["users.conversations"] = (url) =>
      result({ channels: url.searchParams.get("user") === installerId ? both : [...both, hidden] });
    await expect(listSlackChannels(credentials)).resolves.toEqual([
      { id: account.platformAccountId, username: "release", displayName: "#release · Acme", metadata },
    ]);
    await expect(verifySlackConnection({ ...credentials, botToken: "xoxp-invalid" })).rejects.toThrow("bot token");
    expect(calls("auth.test")).toHaveLength(1);
  });
  it.each([
    { is_private: true },
    { is_member: false },
    { is_archived: true },
    { is_shared: true },
    { is_pending_ext_shared: true },
    { context_team_id: "T999999" },
  ])("fails closed on a changed channel %j", async (change) => {
    overrides["conversations.info"] = () => result({ channel: { ...channel, ...change } });
    const publication = await new SlackPublisher(options).post({ text: "Hi" });
    expect(publication.error).not.toBe(PostErrorType.NO_ERROR);
    expect(calls("chat.postMessage")).toHaveLength(0);
  });
  it("refuses a swapped team, bot or installer without membership", async () => {
    await expect(verifySlackConnection({ ...credentials, teamId: "T123XXX" })).rejects.toThrow("bot token");
    await expect(verifySlackConnection({ ...credentials, botUserId: "U123XXX" })).rejects.toThrow("bot token");
    overrides["users.conversations"] = () => result({ channels: [] });
    await expect(verifySlackConnection(credentials)).rejects.toThrow("membership");
  });
  it("rejects broadcast mentions, overlong text, credentials and destination overrides", async () => {
    for (const text of ["<!here>", "@CHANNEL", "@everyone", botToken, "a".repeat(4001)])
      expect(SlackPublisher.validate({ text }).isValid).toBe(false);
    expect(
      SlackPublisher.validate({ media: [{ type: "image", path: "file", size: 32 * 1024 * 1024 + 1 }] }).isValid,
    ).toBe(false);
    const invalid = { credentials, channelId: "C987654" };
    const posts = await post({
      platforms: ["slack"],
      options: { slack: invalid },
      content: { text: "Hi" },
    });
    expect(posts.get("slack")?.error).toBe(PostErrorType.INVALID_CONTENT);
    expect(request).not.toHaveBeenCalled();
  });
  it("escapes markup, pins the destination and retains every timestamp digit", async () => {
    const publisher = new SlackPublisher(options);
    const published = await publisher.post({ text: "Hi <@U123ABC> & team" });
    expect(published).toMatchObject({
      id: target.nativePostId,
      url: "https://team.slack.com/archives/C123ABC/p1720000000000001",
      error: PostErrorType.NO_ERROR,
    });
    expect(payload("chat.postMessage")).toEqual({
      channel: channelId,
      text: "Hi &lt;@U123ABC&gt; &amp; team",
      parse: "none",
      mrkdwn: false,
      unfurl_links: false,
      unfurl_media: false,
    });
    expect(JSON.stringify({ published, publisher })).not.toContain(botToken);
  });
  it("keeps all subsequent segments on the verified root", async () => {
    const overlay = buildReplyOverlay("slack", { parentPostId: target.nativePostId });
    expect(overlay?.platform).toBe("slack");
    const published = await new SlackPublisher({ slack: { credentials, ...overlay?.options } }).post({
      text: "Update",
    });
    expect(published.id).toBe(channelId + ":" + posted);
    expect(payload("chat.postMessage")).toMatchObject({ thread_ts: root.ts, reply_broadcast: false });
    expect(extractChainStep("slack", published)).toEqual({ postId: target.nativePostId });
  });
  it("uploads bytes only to a signed URL, rechecks privacy, shares once and resolves the share timestamp", async () => {
    const publication = await sendFile();
    expect(publication.get("slack")).toMatchObject({ id: target.nativePostId });
    const signed = request.mock.calls.find(([url]) => String(url).startsWith("https://files.slack.com/"));
    expect(signed?.[1]).toMatchObject({
      redirect: "error",
      headers: { "Content-Type": "application/octet-stream" },
      body: expect.objectContaining({ size: 5555 }),
    });
    expect(JSON.stringify(signed)).not.toContain(botToken);
    expect(calls("conversations.info").length).toBeGreaterThanOrEqual(2);
    expect(payload("files.completeUploadExternal")).toEqual({
      channel_id: channelId,
      initial_comment: "Launch!",
      files: [{ id: "F123ABC", title: "attachment-1.mp4" }],
    });
    expect(calls("files.completeUploadExternal")).toHaveLength(1);
    expect(calls("chat.postMessage")).toHaveLength(0);
  });
  it("does not follow a hostile upload URL", async () => {
    overrides["files.getUploadURLExternal"] = () =>
      result({ file_id: "F123ABC", upload_url: "https://files.slack.com.bad.invalid/upload/demo" });
    await sendFile();
    expect(request.mock.calls.every(([url]) => new URL(String(url)).hostname === "slack.com")).toBe(true);
    expect(calls("files.completeUploadExternal")).toHaveLength(0);
  });
  it("does not duplicate or report success for a share with an unknown timestamp", async () => {
    overrides["files.info"] = () => result({ file: { id: "F999999" } });
    const publication = await sendFile();
    expect(publication.get("slack")?.error).toBe(PostErrorType.API_ERROR);
    expect(calls("files.completeUploadExternal")).toHaveLength(1);
  });
  it("counts channel members and bot message reactions and replies", async () => {
    const publisher = new SlackPublisher(options);
    await expect(publisher.getPostAnalytics([{ postId: target.nativePostId }])).resolves.toMatchObject({
      results: [
        { status: "ok", metrics: { likes: 6, comments: 3 }, platformMetrics: { reactions: 6, reply_count: 3 } },
      ],
    });
    await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({
      metrics: { followers: 9 },
      platformMetrics: { num_members: 9 },
    });
    overrides["reactions.get"] = () =>
      result({ type: "message", channel: channelId, message: { ...root, user: installerId, bot_id: undefined } });
    await expect(listSocialPostComments(account, thread)).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(calls("conversations.replies")).toHaveLength(0);
  });
  it("returns only human replies in this thread, accepts opaque pagination and reports Slack retry delays", async () => {
    overrides["conversations.replies"] = () =>
      result({
        messages: [
          root,
          reply,
          { ...reply, user: botUserId },
          { ...reply, thread_ts: posted },
          { ...reply, bot_id: "B333333" },
        ],
        response_metadata: { next_cursor: "YXNkZg==" },
      });
    const first = await listSocialPostComments(account, thread, { limit: 80 });
    expect(first).toMatchObject({
      ok: true,
      data: { data: [{ ...target, likeCount: 1, liked: true }], nextCursor: "YXNkZg==" },
    });
    expect(new URL(String(calls("conversations.replies")[0][0])).searchParams.get("limit")).toBe("15");
    overrides["conversations.replies"] = () =>
      new Response(botToken, { status: 429, headers: { "Retry-After": "55" } });
    const second = await listSocialPostComments(account, thread, { cursor: "YXNkZg==" });
    expect(second).toMatchObject({ ok: false, error: { code: "rate_limited", retryAfterSeconds: 55 } });
    expect(JSON.stringify(second)).not.toContain(botToken);
  });
  it("rechecks the author and thread before a non-broadcast reply or an idempotent reaction", async () => {
    overrides["reactions.add"] = () => result({ ok: false, error: "already_reacted" });
    await expect(replyToSocialComment({ account, target, text: "Thanks!" })).resolves.toMatchObject({
      ok: true,
      data: { nativeId: channelId + ":" + posted },
    });
    expect(payload("chat.postMessage")).toMatchObject({ thread_ts: root.ts, reply_broadcast: false });
    await expect(likeSocialItem({ account, target })).resolves.toEqual({ ok: true, data: { liked: true } });
    expect(payload("reactions.add")).toEqual({ name: "+1", channel: channelId, timestamp: reply.ts });
    const stale = { ...target, author: { id: "U123DDD" } };
    await expect(replyToSocialComment({ account, target: stale, text: "Again!" })).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(calls("chat.postMessage")).toHaveLength(1);
  });
  it("never reissues a write after losing the response or leaks error details", async () => {
    overrides["chat.postMessage"] = () => {
      throw new Error(botToken);
    };
    const published = await new SlackPublisher(options).post({ text: "Hello" });
    expect(published.error).toBe(PostErrorType.API_ERROR);
    expect(calls("chat.postMessage")).toHaveLength(1);
    expect(JSON.stringify(published)).not.toContain(botToken);
  });
});
