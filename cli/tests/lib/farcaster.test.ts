import { FarcasterAuthProvider } from "../../src/lib/auth/farcaster.js";
import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { collectPostInput } from "../../src/lib/post/input.js";
it("can connect Farcaster and compose a local post", async () => {
  expect(getAuthProvider("farcaster").platform).toBe("farcaster");
  const result = await collectPostInput({ account: ["farcaster:main"], text: "Some community news" }, {} as never, {
    accounts: [],
  });
  expect(result.post.platforms).toEqual(["farcaster"]);
});

it("never sends a token from the environment to a different homeserver or room", async () => {
  const env = process.env;
  try {
    process.env = {
      ...env,
      FARCASTER_INSTANCE_URL: "https://chat.example",
      FARCASTER_FID: "42",
      FARCASTER_SIGNER_KEY: "test-token",
    };
    const context = { secretStore: { backend: "keychain" }, prompt: { interactive: false } } as never;
    const auth = new FarcasterAuthProvider();
    await expect(auth.login({ instanceUrl: "https://other.example" }, context)).rejects.toThrow(
      "FARCASTER_INSTANCE_URL",
    );
    await expect(auth.login({ fid: "43" }, context)).rejects.toThrow("FARCASTER_FID");
    delete process.env.FARCASTER_INSTANCE_URL;
    await expect(auth.login({ instanceUrl: "https://chat.example" }, context)).rejects.toThrow(
      "FARCASTER_INSTANCE_URL",
    );
  } finally {
    process.env = env;
  }
});

it("refuses plaintext storage before requesting a signer", async () => {
  await expect(
    new FarcasterAuthProvider().login({}, { secretStore: { backend: "file-plain" } } as never),
  ).rejects.toThrow("encrypted storage");
});
