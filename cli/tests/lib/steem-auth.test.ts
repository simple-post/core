import { readFile } from "node:fs/promises";

import { verifySteemAccount } from "@simple-post/sdk";

import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { CredentialResolver } from "../../src/lib/credentials.js";
import { collectPostInput } from "../../src/lib/post/input.js";
import { clearSecretPasswordCache, createSecretStore } from "../../src/lib/secrets.js";
import { configureStorage } from "../../src/lib/setup-storage.js";
import { createPromptStub, getExpectedCliPaths, makeTempHome } from "../helpers.js";

import type { PromptSession } from "../../src/lib/ux/prompt.js";

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  verifySteemAccount: jest.fn(),
}));

const flags = { alias: "studio", username: "alice" };
const postingKey = "test-posting-secret";
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(verifySteemAccount).mockResolvedValue({ username: "alice", platformAccountId: "alice" });
});
afterEach(() => {
  clearSecretPasswordCache();
  jest.restoreAllMocks();
});

it("stores only the verified account name in CLI config and encrypts the signing key", async () => {
  jest.replaceProperty(process, "env", {
    ...process.env,
    SIMPLE_POST_CONFIG_PASSWORD: "unit-test-encryption-password",
  });
  const prompt = createPromptStub({ secret: jest.fn().mockResolvedValue(postingKey) }) as unknown as PromptSession;
  const paths = getExpectedCliPaths(await makeTempHome());
  const storage = { backend: "file-encrypted" } as const;
  const secretStore = createSecretStore(paths, storage, prompt);
  const config = await getAuthProvider("steem").login(flags, {
    config: { ...createEmptyCliConfig(), storage },
    secretStore,
    paths,
    prompt,
  });
  expect(verifySteemAccount).toHaveBeenCalledWith({ username: "alice", postingKey });
  expect(JSON.stringify(config)).not.toContain(postingKey);
  expect(await readFile(paths.encryptedSecretsFile, "utf8")).not.toContain(postingKey);
  const resolver = new CredentialResolver(config, secretStore);
  const account = await resolver.resolveAccount("steem", "studio");
  expect(account.postOptions).toEqual({ steem: { credentials: { username: "alice", postingKey } } });
  const input = await collectPostInput(
    { account: ["steem:studio"], text: "News", "steem-title": "New demo", "steem-tags": "video, news" },
    prompt,
    { accounts: [] },
  );
  expect(input.post.options?.steem).toEqual({ title: "New demo", tags: ["video", "news"] });
  await expect(configureStorage({ backend: "file-plain", cliConfig: config, paths, prompt })).rejects.toThrow(
    "Steem posting keys",
  );
});
it("refuses plaintext storage before asking for a private key", async () => {
  const prompt = createPromptStub() as unknown as PromptSession;
  const paths = getExpectedCliPaths(await makeTempHome());
  const secretStore = createSecretStore(paths, { backend: "file-plain" }, prompt);
  await expect(
    getAuthProvider("steem").login(flags, { config: createEmptyCliConfig(), secretStore, paths, prompt }),
  ).rejects.toThrow("encrypted storage");
  expect(prompt.secret).not.toHaveBeenCalled();
  expect(verifySteemAccount).not.toHaveBeenCalled();
});
it("does not use a different environment identity on unattended login", async () => {
  jest.replaceProperty(process, "env", { ...process.env, STEEM_USERNAME: "bob", STEEM_POSTING_KEY: postingKey });
  const prompt = { ...createPromptStub(), interactive: false } as unknown as PromptSession;
  const paths = getExpectedCliPaths(await makeTempHome());
  const secretStore = createSecretStore(paths, { backend: "file-encrypted" }, prompt);
  await expect(
    getAuthProvider("steem").login(flags, { config: createEmptyCliConfig(), secretStore, paths, prompt }),
  ).rejects.toThrow("STEEM_USERNAME");
  expect(verifySteemAccount).not.toHaveBeenCalled();
});
