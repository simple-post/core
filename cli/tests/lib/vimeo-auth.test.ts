import { verifyVimeoAccount } from "@simple-post/sdk";

import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { CredentialResolver } from "../../src/lib/credentials.js";
import { collectPostInput } from "../../src/lib/post/input.js";
import { createSecretStore } from "../../src/lib/secrets.js";
import { createPromptStub, getExpectedCliPaths, makeTempHome } from "../helpers.js";

import type { PromptSession } from "../../src/lib/ux/prompt.js";

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  verifyVimeoAccount: jest.fn(),
}));

afterEach(() => jest.restoreAllMocks());

it("connects a Vimeo account, stores its token separately and resolves posting credentials", async () => {
  jest.replaceProperty(process, "env", { ...process.env, VIMEO_ACCESS_TOKEN: "" });

  jest
    .mocked(verifyVimeoAccount)
    .mockResolvedValue({ id: "42", name: "Team", scope: "public private upload edit interact" });
  const prompt = createPromptStub({
    secret: jest.fn().mockResolvedValue("vimeo-secret"),
  }) as unknown as PromptSession;
  const paths = getExpectedCliPaths(await makeTempHome());
  const secretStore = createSecretStore(paths, { backend: "file-plain" }, prompt);
  const config = await getAuthProvider("vimeo").login(
    { alias: "team" },
    { config: createEmptyCliConfig(), secretStore, paths, prompt },
  );
  expect(JSON.stringify(config)).not.toContain("vimeo-secret");
  const account = await new CredentialResolver(config, secretStore).resolveAccount("vimeo", "team");
  expect(account.postOptions).toEqual({ vimeo: { credentials: { accessToken: "vimeo-secret" } } });
  const input = await collectPostInput(
    { account: ["vimeo:team"], text: "Ready?", "vimeo-title": "My title", "vimeo-privacy-status": "unlisted" },
    prompt,
    {
      accounts: [],
    },
  );
  expect(input.post.platforms).toEqual(["vimeo"]);
  expect(input.post.options?.vimeo).toEqual({ title: "My title", privacyStatus: "unlisted" });
});
