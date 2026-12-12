import path from "node:path";

import axios from "axios";

import {
  MatrixPublisher,
  verifyMatrixConnection,
  post,
  listSocialPostComments,
  likeSocialItem,
  replyToSocialComment,
  validateContentForPlatform,
} from "../src";

const credentials = { instanceUrl: "https://matrix.org", roomId: "!test:matrix.org", accessToken: "private-token" };
const options = { matrix: { credentials } };
const owner = "@writer:matrix.org";
const account = {
  platform: "matrix",
  platformAccountId: "saved",
  accountId: "account",
  credentials,
  accessToken: credentials.accessToken,
};
const postRef = { nativePostId: "$post" };
const message = {
  type: "m.room.message",
  room_id: credentials.roomId,
  event_id: "$post",
  sender: owner,
  content: { body: "News", msgtype: "m.text" },
};
const reply = {
  ...message,
  event_id: "$comment",
  sender: "@other:matrix.org",
  content: { body: "Great", msgtype: "m.text", "m.relates_to": { rel_type: "m.thread", event_id: "$post" } },
};
const target = { nativeId: "$comment", nativePostId: "$post", body: "Great", canReply: true, canLike: true };
let request: jest.SpyInstance;
function respond(data: unknown, status = 200) {
  request.mockResolvedValueOnce({ data, status });
}
function room(rule = "public", encrypted = false) {
  respond({ user_id: owner });
  respond({ membership: "join" });
  respond({ join_rule: rule });
  if (encrypted) respond({ algorithm: "m.megolm.v1.aes-sha2" });
  else respond({ errcode: "M_NOT_FOUND" }, 404);
}
beforeEach(() => {
  request = jest.spyOn(axios, "request").mockRejectedValue(new Error("private-token"));
});
afterEach(() => request.mockRestore());
it("verifies origin, identity, room membership and encryption before binding a Matrix account", async () => {
  for (const instanceUrl of [
    "http://chat.org",
    "https://127.0.0.1",
    "https://matrix.org/path",
    "https://user@chat.org",
  ]) {
    await expect(verifyMatrixConnection({ ...credentials, instanceUrl })).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
  room();
  await expect(verifyMatrixConnection(credentials)).resolves.toMatchObject({
    username: owner,
    metadata: { roomId: credentials.roomId, userId: owner },
  });
  expect(request.mock.calls[0][0]).toMatchObject({ proxy: false, maxRedirects: 0, lookup: expect.any(Function) });
  respond({ user_id: "@wrong:matrix.org" });
  await expect(verifyMatrixConnection({ ...credentials, userId: owner })).rejects.toThrow();
});
it("refuses ambiguous encryption, private rooms and conflicting publishing controls", async () => {
  respond({ user_id: owner });
  respond({ membership: "join" });
  respond({ join_rule: "public" });
  respond("error", 404);
  await expect(verifyMatrixConnection(credentials)).rejects.toThrow();
  room("invite");
  await expect(verifyMatrixConnection(credentials)).rejects.toThrow();
  room("public", true);
  await expect(verifyMatrixConnection(credentials)).rejects.toThrow();
  const matrix = { credentials, visibility: "private" };
  const result = await post({ platforms: ["matrix"], content: { text: "Hello" }, options: { matrix } });
  expect(result.get("matrix")?.error).toBe("INVALID_CONTENT");
  expect(request.mock.calls.every(([c]) => c.method === "GET")).toBe(true);
  expect(validateContentForPlatform("matrix", { text: "x".repeat(12_001) }).isValid).toBe(false);
});
it("sends a native event with a transaction ID and no room-wide mentions", async () => {
  room();
  respond({});
  room();
  respond({});
  respond({ event_id: "$post" });
  const result = await post({ platforms: ["matrix"], content: { text: "News @room" }, options });
  expect(result.get("matrix")).toMatchObject({ id: "$post" });
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({
    method: "PUT",
    url: expect.stringMatching(/\/send\/m\.room\.message\/[a-f0-9-]+$/u),
    data: { body: "News @room", "m.mentions": {} },
  });
});
it("rechecks room encryption after a file upload and before sending the caption", async () => {
  // eslint-disable-next-line unicorn/prefer-module -- Jest runs the fixture in CommonJS.
  const file = path.join(__dirname, "fixtures", "portrait.mp4");
  room();
  respond({});
  room();
  respond({});
  request.mockImplementationOnce(async ({ data }) => {
    for await (const chunk of data) {
      expect(chunk.length).toBeGreaterThan(0);
    }
    return { status: 200, data: { content_uri: "mxc://matrix.org/clip" } };
  });
  room("public", true);
  const result = await post({
    platforms: ["matrix"],
    content: { text: "Preview", media: [{ type: "video", path: file }] },
    options,
  });
  expect(result.get("matrix")?.error).not.toBe("NO_ERROR");
  expect(request.mock.calls.filter(([c]) => c.method === "POST")).toHaveLength(1);
  expect(request.mock.calls.some(([c]) => c.method === "PUT")).toBe(false);
});
it("maps joined members and thread counts, deduplicating reactions and omitting non-likes", async () => {
  const publisher = new MatrixPublisher(options);
  room();
  respond({ joined: { [owner]: {}, other: {} } });
  await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({ metrics: { followers: 2 } });
  room();
  respond({ ...message, unsigned: { "m.relations": { "m.thread": { count: 3 } } } });
  const reaction = {
    sender: "alice",
    type: "m.reaction",
    content: { "m.relates_to": { event_id: "$post", rel_type: "m.annotation", key: "👍" } },
  };
  respond({ chunk: [reaction, reaction, reply] });
  await expect(publisher.getPostAnalytics([{ postId: "$post" }])).resolves.toMatchObject({
    results: [{ metrics: { likes: 1, comments: 3 } }],
  });
});
it("isolates native thread messages and checks stale replies before acting", async () => {
  room();
  respond(message);
  respond({});
  respond({ chunk: [message, reply, { ...reply, room_id: "!other:matrix.org" }], next_batch: "cursor" });
  const result = await listSocialPostComments(account, postRef);
  expect(result).toMatchObject({
    ok: true,
    data: { data: [{ nativeId: "$comment", body: "Great", canReply: true }], nextCursor: "cursor" },
  });
  room();
  respond(message);
  respond(reply);
  room();
  respond({});
  respond({ event_id: "$answer" });
  await expect(replyToSocialComment({ account, target, text: "Thanks!" })).resolves.toMatchObject({
    ok: true,
    data: { nativeId: "$answer" },
  });
  expect(request.mock.calls.at(-1)?.[0].data["m.relates_to"]).toMatchObject({
    event_id: "$post",
    rel_type: "m.thread",
    "m.in_reply_to": { event_id: "$comment" },
  });
  room();
  respond(message);
  respond({ ...reply, content: message.content });
  await expect(likeSocialItem({ account, target })).resolves.toMatchObject({ ok: false, error: { code: "not_found" } });
  room();
  respond(message);
  respond(reply);
  room();
  respond({});
  respond({ event_id: "$react" });
  await expect(likeSocialItem({ account, target })).resolves.toMatchObject({ ok: true, data: { liked: true } });
  expect(request.mock.calls.at(-1)?.[0].data["m.relates_to"]).toMatchObject({ key: "👍", event_id: "$comment" });
});
it("never retries an uncertain write or returns a token in the diagnostic", async () => {
  room();
  respond(message);
  respond(reply);
  room();
  respond({});
  const result = await replyToSocialComment({ account, target, text: "Thanks!" });
  expect(result).toMatchObject({ ok: false, error: { code: "uncertain" } });
  expect(JSON.stringify(result)).not.toContain(credentials.accessToken);
  expect(request.mock.calls.filter(([c]) => c.method === "PUT")).toHaveLength(1);
});

it("blocks both Inbox writes when room privacy changes during the thread lookup", async () => {
  room();
  respond(message);
  respond(reply);
  room("public", true);
  await expect(replyToSocialComment({ account, target, text: "Thanks!" })).resolves.toMatchObject({
    ok: false,
    error: { code: "permission_required" },
  });
  room();
  respond(message);
  respond(reply);
  room("invite");
  await expect(likeSocialItem({ account, target })).resolves.toMatchObject({
    ok: false,
    error: { code: "permission_required" },
  });
  expect(request.mock.calls.some(([c]) => c.method === "PUT")).toBe(false);
});

it("checks message and reaction permissions separately and blocks restricted writes before sending", async () => {
  const levels = { users: { [owner]: 10 }, events_default: 50, events: { "m.reaction": 10 } };
  room();
  respond(levels);
  const publisher = new MatrixPublisher(options);
  expect(await publisher.validateReadiness()).toHaveLength(1);
  room();
  respond(message);
  respond(levels);
  respond({ chunk: [reply] });
  await expect(listSocialPostComments(account, postRef)).resolves.toMatchObject({
    ok: true,
    data: { data: [{ canReply: false, canLike: true }] },
  });
  room();
  respond(message);
  respond(reply);
  room();
  respond({ events: { "m.reaction": 50 } });
  await expect(likeSocialItem({ account, target })).resolves.toMatchObject({
    ok: false,
    error: { code: "permission_required" },
  });
  expect(request.mock.calls.every(([c]) => c.method === "GET")).toBe(true);
});

it("respects the room creator exemption and defaults when no power levels are set", async () => {
  const publisher = new MatrixPublisher({ matrix: { credentials: { ...credentials, roomId: "!v12room" } } });
  room();
  respond({ events_default: 70 });
  respond({ sender: "@creator:example.org", content: { room_version: "12", additional_creators: [owner] } });
  expect(await publisher.validateReadiness()).toEqual([]);
  room();
  respond({ errcode: "M_NOT_FOUND" }, 404);
  expect(await publisher.validateReadiness()).toEqual([]);
});
