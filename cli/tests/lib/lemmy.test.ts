import axios from "axios";

import { LemmyAuthProvider } from "../../src/lib/auth/lemmy.js";
import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { CredentialResolver } from "../../src/lib/credentials.js";
import { collectPostInput } from "../../src/lib/post/input.js";
import { createSecretStore } from "../../src/lib/secrets.js";
import { getExpectedCliPaths, makeTempHome } from "../helpers.js";

afterEach(() => {
  jest.restoreAllMocks();
});

it("resolves the selected community for direct publishing without writing the bearer to config", async () => {
  const instanceUrl = "https://home.example";
  const paths = getExpectedCliPaths(await makeTempHome());
  const prompt = { interactive: false, log: jest.fn() } as never;
  const secretStore = createSecretStore(paths, { backend: "file-plain" }, prompt);
  const config = createEmptyCliConfig();
  config.storage = { backend: "file-plain" };
  jest
    .spyOn(axios, "request")
    .mockResolvedValueOnce({
      status: 200,
      data: { version: "0.19.22", my_user: { local_user_view: { person: { id: 5, name: "author", local: true } } } },
    })
    .mockResolvedValueOnce({
      status: 200,
      data: { community_view: { community: { id: 19, name: "news", actor_id: instanceUrl + "/c/news" } } },
    });
  const result = await new LemmyAuthProvider().login(
    { alias: "local", instanceUrl, community: "news", apiKey: "private-token" },
    { config, paths, prompt, secretStore },
  );
  expect(result.lemmy.accounts[0]).toMatchObject({
    alias: "local",
    userId: instanceUrl + "#5/19",
    username: "author@home.example",
  });
  expect(JSON.stringify(result)).not.toContain("private-token");
  await expect(new CredentialResolver(result, secretStore).resolveAccount("lemmy", "local")).resolves.toMatchObject({
    postOptions: {
      lemmy: {
        credentials: {
          instanceUrl,
          community: "news@home.example",
          personId: 5,
          communityId: 19,
          accessToken: "private-token",
        },
      },
    },
  });
});

it("carries options through local and hosted post input", async () => {
  expect(getAuthProvider("lemmy").platform).toBe("lemmy");
  const result = await collectPostInput(
    {
      account: ["lemmy:main"],
      text: "Some community news",
      "lemmy-title": "Our announcement",
      "lemmy-link": "https://example.net",
      "lemmy-sensitive": true,
    },
    {} as never,
    { accounts: [] },
  );
  expect(result.post.platforms).toEqual(["lemmy"]);
  expect(result.post.options?.lemmy).toMatchObject({
    title: "Our announcement",
    link: "https://example.net",
    sensitive: true,
  });
});
