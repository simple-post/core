import { verifyNostrConnection } from "@simple-post/sdk";

import { NostrAuthProvider } from "../../src/lib/auth/nostr.js";
import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { collectPostInput } from "../../src/lib/post/input.js";
import { configureStorage } from "../../src/lib/setup-storage.js";

import type { AuthProviderContext } from "../../src/lib/auth/provider.js";

jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), verifyNostrConnection: jest.fn() }));
it("requires protected CLI storage, records only public metadata and refuses downgrade", async () => {
  const auth = new NostrAuthProvider();
  expect(getAuthProvider("nostr").platform).toBe("nostr");
  const config = createEmptyCliConfig();
  const accessToken = "dedicated-social-secret";
  const relays = ["wss://relay.example/"];
  const id = "a".repeat(64);
  const secretStore = { backend: "file-plain", write: jest.fn() };
  const prompt = {
    interactive: true,
    secret: jest.fn().mockResolvedValue(accessToken),
    log: jest.fn(),
    confirm: jest.fn().mockResolvedValue(true),
  };
  const context = { config, prompt, secretStore } as unknown as AuthProviderContext;
  const flags = { alias: "main", relays: relays[0] };
  await expect(auth.login(flags, context)).rejects.toThrow("encrypted");
  expect(prompt.secret).not.toHaveBeenCalled();
  secretStore.backend = "keychain";
  jest
    .mocked(verifyNostrConnection)
    .mockResolvedValue({ id, username: "npub1fixture", displayName: "Nostr", metadata: { publicKey: id, relays } });
  const saved = await auth.login(flags, context);
  expect(JSON.stringify(saved)).not.toContain(accessToken);
  expect(saved.nostr.accounts[0].settings).toEqual({ publicKey: id, relays });
  expect(secretStore.write).toHaveBeenCalledWith(expect.any(String), { accessToken });
  const result = await collectPostInput({ account: ["nostr:main"], text: "Public update" }, context.prompt, {
    accounts: [],
  });
  expect(result.post.platforms).toEqual(["nostr"]);
  await expect(
    configureStorage({ backend: "file-plain", cliConfig: saved, prompt: context.prompt, paths: context.paths }),
  ).rejects.toThrow("Nostr");
});
