import { connectPeerTube, refreshPeerTube } from "@simple-post/sdk";

import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { CredentialResolver } from "../../src/lib/credentials.js";
import { collectPostInput } from "../../src/lib/post/input.js";
import { createSecretStore } from "../../src/lib/secrets.js";
import { createPromptStub, getExpectedCliPaths, makeTempHome } from "../helpers.js";

import type { PromptSession } from "../../src/lib/ux/prompt.js";

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  connectPeerTube: jest.fn(),
  refreshPeerTube: jest.fn(),
}));

const instanceUrl = "https://video.example";
const destination = { instanceUrl, channelName: "studio", channelId: 8, accountId: 7 };
const profile = {
  destination,
  username: "studio@video.example",
  displayName: "Studio",
  platformAccountId: instanceUrl + "#8",
  accessToken: "expired-secret",
  refreshToken: "refresh-secret",
  expiresAt: new Date(0),
  refreshTokenExpiresAt: new Date(Date.now() + 86_400_000),
};
beforeEach(() => jest.resetAllMocks());
afterEach(() => jest.restoreAllMocks());

it("connects a channel, rotates an expired token once under the CLI secret lock and passes explicit visibility", async () => {
  jest.mocked(connectPeerTube).mockResolvedValue(profile);
  jest.mocked(refreshPeerTube).mockResolvedValue({
    ...profile,
    accessToken: "fresh-secret",
    refreshToken: "rotated-secret",
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  const prompt = createPromptStub({
    secret: jest.fn().mockResolvedValue("one-time-secret"),
  }) as unknown as PromptSession;
  const paths = getExpectedCliPaths(await makeTempHome());
  const secretStore = createSecretStore(paths, { backend: "file-plain" }, prompt);
  const flags = { alias: "studio", instanceUrl, channelName: "studio" };
  const config = await getAuthProvider("peertube").login(flags, {
    config: createEmptyCliConfig(),
    secretStore,
    paths,
    prompt,
  });
  expect(JSON.stringify(config)).not.toContain("one-time-secret");
  expect(JSON.stringify(config)).not.toContain(profile.refreshToken);
  expect(JSON.stringify(config)).not.toContain(profile.accessToken);
  const resolver = new CredentialResolver(config, secretStore);
  for (let index = 0; index < 2; index++) {
    const saved = await resolver.resolveAccount("peertube", "studio");
    expect(saved.postOptions).toEqual({ peertube: { credentials: { ...destination, accessToken: "fresh-secret" } } });
  }
  expect(refreshPeerTube).toHaveBeenCalledTimes(1);
  expect(refreshPeerTube).toHaveBeenCalledWith(destination, profile.refreshToken);
  const input = await collectPostInput(
    {
      account: ["peertube:studio"],
      text: "New release",
      "peertube-title": "Demo",
      "peertube-privacy-status": "unlisted",
    },
    prompt,
    { accounts: [] },
  );
  expect(input.post.platforms).toEqual(["peertube"]);
  expect(input.post.options?.peertube).toEqual({ title: "Demo", privacyStatus: "unlisted" });
});

it("never sends an environment secret to a different instance", async () => {
  jest.replaceProperty(process, "env", {
    ...process.env,
    PEERTUBE_INSTANCE_URL: instanceUrl,
    PEERTUBE_CHANNEL_NAME: "studio",
    PEERTUBE_REFRESH_TOKEN: "one-time-secret",
  });
  const prompt = { ...createPromptStub(), interactive: false } as unknown as PromptSession;
  const paths = getExpectedCliPaths(await makeTempHome());
  const secretStore = createSecretStore(paths, { backend: "file-plain" }, prompt);
  const flags = { alias: "studio", instanceUrl: "https://other.example", channelName: "studio" };
  await expect(
    getAuthProvider("peertube").login(flags, { config: createEmptyCliConfig(), secretStore, paths, prompt }),
  ).rejects.toThrow("matching PEERTUBE_INSTANCE_URL");
  expect(connectPeerTube).not.toHaveBeenCalled();
});
