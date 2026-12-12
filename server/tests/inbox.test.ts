import { listSocialPostComments, replyToSocialComment } from "@simple-post/sdk";
import express from "express";

import { getAccountById } from "../src/config/accounts.js";
import inbox from "../src/routes/inbox.js";

import type { AddressInfo } from "node:net";

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  listSocialPostComments: jest.fn(),
  replyToSocialComment: jest.fn(),
}));
jest.mock("../src/config/accounts.js", () => ({ getAccountById: jest.fn() }));

it("stateless inbox looks up a fresh reply target and never accepts or returns private metadata", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/inbox", inbox);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const request = async (action: string, data: object) =>
    fetch(`http://127.0.0.1:${port}/api/v1/inbox/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: "a", postId: "p", ...data }),
    });
  try {
    jest.mocked(getAccountById).mockReturnValue({
      id: "a",
      platform: "discord",
      rawPlatform: "discord",
      credentials: { botToken: "test-key", channelId: "channel" },
    });
    const target = {
      nativeId: "r",
      nativePostId: "p",
      body: "hello",
      canReply: true,
      replyTarget: { private: "private-id" },
    };
    jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [target] } });
    jest
      .mocked(replyToSocialComment)
      .mockResolvedValue({ ok: true, data: { nativeId: "reply", createdAt: new Date().toISOString() } });
    const page = await request("list", {});
    expect(await page.json()).toEqual({
      ok: true,
      data: { data: [{ nativeId: "r", nativePostId: "p", body: "hello", canReply: true }] },
    });
    const forged = await request("reply", { itemId: "r", text: "body", replyTarget: { id: "bad" } });
    expect(forged.status).toBe(400);
    const stale = await request("reply", { itemId: "stale", text: "body" });
    expect(stale.status).toBe(400);
    expect(replyToSocialComment).not.toHaveBeenCalled();
    const reply = await request("reply", { itemId: "r", text: "body" });
    expect(reply.status).toBe(200);
    expect(replyToSocialComment).toHaveBeenCalledWith({
      account: expect.objectContaining({ platformAccountId: "channel", accessToken: "test-key" }),
      text: "body",
      target,
    });
    const instanceUrl = "https://social.example";
    jest.mocked(getAccountById).mockReturnValue({
      id: "a",
      platform: "misskey",
      rawPlatform: "misskey",
      platformAccountId: instanceUrl + "#u",
      credentials: { instanceUrl, accessToken: "private-token" },
    });
    const result = await request("reply", { itemId: "r", text: "Thanks!" });
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain("private-token");
    expect(replyToSocialComment).toHaveBeenLastCalledWith({
      account: expect.objectContaining({
        platform: "misskey",
        platformAccountId: instanceUrl + "#u",
        accessToken: "private-token",
        credentials: expect.objectContaining({ instanceUrl }),
      }),
      text: "Thanks!",
      target,
    });
  } finally {
    server.close();
  }
});

it("passes the configured Lemmy home server, community and user to the native provider, without exposing credentials", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/inbox", inbox);
  const credentials = {
    instanceUrl: "https://home.example",
    community: "news@home.example",
    personId: 5,
    communityId: 19,
    accessToken: "example-token",
  };
  jest.mocked(getAccountById).mockReturnValue({ id: "news", platform: "lemmy", rawPlatform: "lemmy", credentials });
  jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [] } });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const result = await fetch(`http://127.0.0.1:${port}/api/v1/inbox/list`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: "news", postId: "8", limit: 12 }),
    });
    expect(await result.json()).toEqual({ ok: true, data: { data: [] } });
    expect(listSocialPostComments).toHaveBeenLastCalledWith(
      expect.objectContaining({ platform: "lemmy", credentials, accessToken: "example-token" }),
      { nativePostId: "8" },
      { limit: 12 }
    );
  } finally {
    server.close();
  }
});

it("passes the configured Hive account to the native provider, without exposing credentials", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/inbox", inbox);
  const credentials = { username: "author", postingKey: "example-token" };
  jest.mocked(getAccountById).mockReturnValue({ id: "news", platform: "hive", rawPlatform: "hive", credentials });
  jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [] } });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const result = await fetch(`http://127.0.0.1:${port}/api/v1/inbox/list`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: "news", postId: "author/entry", limit: 12 }),
    });
    expect(await result.json()).toEqual({ ok: true, data: { data: [] } });
    expect(listSocialPostComments).toHaveBeenLastCalledWith(
      expect.objectContaining({
        platform: "hive",
        credentials: { username: "author" },
        platformAccountId: "author",
        accessToken: "example-token",
      }),
      { nativePostId: "author/entry" },
      { limit: 12 }
    );
  } finally {
    server.close();
  }
});

it("pins Steem replies to the configured author without returning a signing key", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/inbox", inbox);
  const credentials = { username: "alice", postingKey: "test-posting-secret" };
  const saved = { id: "blog", platform: "steem" as const, rawPlatform: "steem", credentials };
  jest.mocked(getAccountById).mockReturnValue(saved);
  const target = { nativeId: "bob/first", nativePostId: "alice/post", body: "Hi", canReply: true };
  jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [target] } });
  jest.mocked(replyToSocialComment).mockResolvedValue({
    ok: true,
    data: { nativeId: "alice/reply", createdAt: new Date().toISOString() },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const reply = () =>
      fetch(`http://127.0.0.1:${port}/api/v1/inbox/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: "blog", postId: "alice/post", itemId: "bob/first", text: "Thanks!" }),
      });
    const result = await reply();
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain(credentials.postingKey);
    expect(replyToSocialComment).toHaveBeenLastCalledWith({
      account: expect.objectContaining({
        platform: "steem",
        platformAccountId: "alice",
        accessToken: credentials.postingKey,
      }),
      target,
      text: "Thanks!",
    });
    jest.mocked(getAccountById).mockReturnValue({ ...saved, platformAccountId: "other" });
    const mismatch = await reply();
    expect(mismatch.status).toBe(400);
  } finally {
    server.close();
  }
});
