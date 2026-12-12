import { verifySlackConnection } from "@simple-post/sdk";

import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { SlackAuthProvider } from "../../src/lib/auth/slack.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { collectPostInput } from "../../src/lib/post/input.js";
import { configureStorage } from "../../src/lib/setup-storage.js";

import type { AuthProviderContext } from "../../src/lib/auth/provider.js";

jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), verifySlackConnection: jest.fn() }));
it("requires protected CLI storage, records only public metadata and refuses downgrade", async () => {
  const auth = new SlackAuthProvider();
  expect(getAuthProvider("slack").platform).toBe("slack");
  const config = createEmptyCliConfig();
  const accessToken = "xoxb-unit-secret";
  const teamId = "T123ABC",
    channelId = "C123ABC";
  const metadata = { teamId, channelId, botUserId: "U123ABC", isPrivate: true };
  const id = "T123ABC:C123ABC:private";
  const secretStore = { backend: "file-plain", write: jest.fn() };
  const prompt = {
    interactive: true,
    secret: jest.fn().mockResolvedValue(accessToken),
    log: jest.fn(),
    confirm: jest.fn().mockResolvedValue(true),
  };
  const context = { config, prompt, secretStore } as unknown as AuthProviderContext;
  const flags = { alias: "main", teamId, channelId, privateChannel: true };
  await expect(auth.login(flags, context)).rejects.toThrow("encrypted");
  expect(prompt.secret).not.toHaveBeenCalled();
  secretStore.backend = "keychain";
  await expect(auth.login({ ...flags, botToken: accessToken }, context)).rejects.toThrow("masked");
  jest.mocked(verifySlackConnection).mockResolvedValue({ id, username: "release", displayName: "Slack", metadata });
  const saved = await auth.login(flags, context);
  expect(verifySlackConnection).toHaveBeenCalledWith({ teamId, channelId, botToken: accessToken, isPrivate: true });
  expect(JSON.stringify(saved)).not.toContain(accessToken);
  expect(saved.slack.accounts[0].settings).toEqual(metadata);
  expect(secretStore.write).toHaveBeenCalledWith(expect.any(String), { accessToken });
  const result = await collectPostInput({ account: ["slack:main"], text: "Public update" }, context.prompt, {
    accounts: [],
  });
  expect(result.post.platforms).toEqual(["slack"]);
  await expect(
    configureStorage({ backend: "file-plain", cliConfig: saved, prompt: context.prompt, paths: context.paths }),
  ).rejects.toThrow("Slack");
});
