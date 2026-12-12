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
