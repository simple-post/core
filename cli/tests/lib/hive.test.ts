import { verifyHiveConnection } from "@simple-post/sdk";

import { HiveAuthProvider } from "../../src/lib/auth/hive.js";
import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { CredentialResolver } from "../../src/lib/credentials.js";
import { collectPostInput } from "../../src/lib/post/input.js";
import { clearSecretPasswordCache, createSecretStore } from "../../src/lib/secrets.js";
import { configureStorage } from "../../src/lib/setup-storage.js";
import { getExpectedCliPaths, makeTempHome } from "../helpers.js";

jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), verifyHiveConnection: jest.fn() }));
afterEach(() => {
  clearSecretPasswordCache();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it("stores posting credentials in encrypted CLI storage and prevents migration to plaintext", async () => {
  const key = "test-only";
  jest.replaceProperty(process, "env", {
    ...process.env,
    HIVE_USERNAME: "author",
    HIVE_POSTING_KEY: key,
    SIMPLE_POST_CONFIG_PASSWORD: "unit tests only",
  });
  const prompt = { interactive: false, log: jest.fn() } as never;
  const paths = getExpectedCliPaths(await makeTempHome());
  const config = createEmptyCliConfig();
  config.storage = { backend: "file-encrypted" };
  const secretStore = createSecretStore(paths, config.storage, prompt);
  const auth = new HiveAuthProvider();
  const context = { prompt, paths, config, secretStore };
  await expect(auth.login({ username: "someone" }, context)).rejects.toThrow("HIVE_USERNAME");
  await expect(
    auth.login({}, { ...context, config: { ...config, storage: { backend: "file-plain" } } }),
  ).rejects.toThrow("encrypted");
  expect(verifyHiveConnection).not.toHaveBeenCalled();
  jest.mocked(verifyHiveConnection).mockResolvedValueOnce({
    id: "author",
    username: "author",
    displayName: "@author",
    lastPost: undefined,
    lastRootPost: undefined,
  });
  const result = await auth.login({ alias: "blog" }, context);
  expect(verifyHiveConnection).toHaveBeenCalledWith({ username: "author", postingKey: key });
  expect(JSON.stringify(result)).not.toContain(key);
  await expect(new CredentialResolver(result, secretStore).resolveAccount("hive", "blog")).resolves.toMatchObject({
    postOptions: { hive: { credentials: { username: "author", postingKey: key } } },
  });
  await expect(configureStorage({ backend: "file-plain", cliConfig: result, paths, prompt })).rejects.toThrow(
    "encrypted",
  );
});
it("composes posts with a Hive title and tags", async () => {
  expect(getAuthProvider("hive").platform).toBe("hive");
  const input = await collectPostInput(
    { account: ["hive:blog"], text: "News", "hive-title": "Weekly roundup", "hive-tags": "travel, bike" },
    {} as never,
    { accounts: [] },
  );
  expect(input.post.options?.hive).toEqual({ title: "Weekly roundup", tags: ["travel", "bike"] });
});
