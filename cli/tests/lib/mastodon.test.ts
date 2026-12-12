import { verifyMastodonAccount } from "@simple-post/sdk";

import { MastodonAuthProvider } from "../../src/lib/auth/mastodon.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { CredentialResolver } from "../../src/lib/credentials.js";
import { collectPostInput } from "../../src/lib/post/input.js";
import { createSecretStore } from "../../src/lib/secrets.js";
import { getExpectedCliPaths, makeTempHome } from "../helpers.js";

import type { PromptSession } from "../../src/lib/ux/prompt.js";

jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), verifyMastodonAccount: jest.fn() }));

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
  jest.mocked(verifyMastodonAccount).mockResolvedValue({
    instanceUrl,
    platformAccountId: instanceUrl + "#9",
    displayName: "Ada",
    username: "ada@social.example",
    profilePicture: undefined,
    followers: 0,
    following: 0,
    posts: 0,
  });
  const saved = await new MastodonAuthProvider().login(
    { instanceUrl, alias: "main" },
    { config, paths, prompt, secretStore },
  );
  expect(JSON.stringify(saved)).not.toContain("example-token");
  expect(saved.mastodon.accounts[0].settings).toEqual({ instanceUrl });
  const resolver = new CredentialResolver(saved, secretStore);
  const target = await resolver.resolveAccount("mastodon", "main");
  const { post } = await collectPostInput(
    {
      account: ["mastodon:main"],
      text: "Review",
      "mastodon-visibility": "unlisted",
      "mastodon-sensitive": false,
      "mastodon-spoiler-text": "Spoilers",
    },
    {} as PromptSession,
    { accounts: [] },
  );
  expect(post.platforms).toEqual(["mastodon"]);
  expect(resolver.injectResolvedAccount(post, target).options?.mastodon).toEqual({
    credentials: { instanceUrl, accessToken: "example-token" },
    visibility: "unlisted",
    sensitive: false,
    spoilerText: "Spoilers",
  });
});
