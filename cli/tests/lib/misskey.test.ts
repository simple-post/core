import { verifyMisskeyAccount } from "@simple-post/sdk";

import { MisskeyAuthProvider } from "../../src/lib/auth/misskey.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { CredentialResolver } from "../../src/lib/credentials.js";
import { collectPostInput } from "../../src/lib/post/input.js";
import { createSecretStore } from "../../src/lib/secrets.js";
import { getExpectedCliPaths, makeTempHome } from "../helpers.js";

import type { PromptSession } from "../../src/lib/ux/prompt.js";

jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), verifyMisskeyAccount: jest.fn() }));

it("stores only account metadata in the config, then resolves the server and post options", async () => {
  const instanceUrl = "https://social.example";
  const paths = getExpectedCliPaths(await makeTempHome());
  const prompt = {
    interactive: true,
    secret: jest.fn().mockResolvedValue("example-token"),
    log: jest.fn(),
  } as unknown as PromptSession;
  const config = createEmptyCliConfig();
  const secretStore = createSecretStore(paths, { backend: "file-plain" }, prompt);
  jest.mocked(verifyMisskeyAccount).mockResolvedValue({
    instanceUrl,
    platformAccountId: instanceUrl + "#9",
    displayName: "Ada",
    username: "ada@social.example",
    profilePicture: undefined,
    followers: 0,
    following: 0,
    posts: 0,
  });
  const saved = await new MisskeyAuthProvider().login(
    { instanceUrl, alias: "main" },
    { config, paths, prompt, secretStore },
  );
  expect(JSON.stringify(saved)).not.toContain("example-token");
  expect(saved.misskey.accounts[0].settings).toEqual({ instanceUrl });
  const resolver = new CredentialResolver(saved, secretStore);
  const target = await resolver.resolveAccount("misskey", "main");
  const { post } = await collectPostInput(
    {
      account: ["misskey:main"],
      text: "Review",
      "misskey-visibility": "home",
      "misskey-sensitive": false,
      "misskey-local-only": true,
      "misskey-spoiler-text": "Spoilers",
    },
    {} as PromptSession,
    { accounts: [] },
  );
  expect(post.platforms).toEqual(["misskey"]);
  expect(resolver.injectResolvedAccount(post, target).options?.misskey).toEqual({
    credentials: { instanceUrl, accessToken: "example-token" },
    visibility: "home",
    sensitive: false,
    localOnly: true,
    spoilerText: "Spoilers",
  });
});

it("will not send an environment token to a server supplied only by a flag", async () => {
  const env = process.env;
  const paths = getExpectedCliPaths(await makeTempHome());
  const prompt = { interactive: false } as PromptSession;
  const context = {
    config: createEmptyCliConfig(),
    paths,
    prompt,
    secretStore: createSecretStore(paths, { backend: "file-plain" }, prompt),
  };
  try {
    process.env = { ...env, MISSKEY_ACCESS_TOKEN: "private-token" };
    delete process.env.MISSKEY_INSTANCE_URL;
    jest.mocked(verifyMisskeyAccount).mockClear();
    const flags = { instanceUrl: "https://another.example" };
    await expect(new MisskeyAuthProvider().login(flags, context)).rejects.toThrow("MISSKEY_INSTANCE_URL");
    process.env.MISSKEY_INSTANCE_URL = "https://social.example";
    await expect(new MisskeyAuthProvider().login(flags, context)).rejects.toThrow("MISSKEY_INSTANCE_URL");
    expect(verifyMisskeyAccount).not.toHaveBeenCalled();
  } finally {
    process.env = env;
  }
});
