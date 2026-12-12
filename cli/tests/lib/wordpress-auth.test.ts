import { WordPressAuthProvider } from "../../src/lib/auth/wordpress.js";
import { createEmptyCliConfig } from "../../src/lib/config.js";
import { CredentialResolver } from "../../src/lib/credentials.js";
import { createSecretStore } from "../../src/lib/secrets.js";
import { getExpectedCliPaths, makeTempHome } from "../helpers.js";

afterEach(() => {
  jest.restoreAllMocks();
});

it("stores the site selected during WordPress.com OAuth and resolves it for direct publishing", async () => {
  const callback = "http://127.0.0.1:5000/oauth/callback";
  jest.replaceProperty(process, "env", {
    ...process.env,
    SIMPLEPOST_ANALYTICS_SCOPES: "wordpress",
    SIMPLE_POST_WORDPRESS_REDIRECT_URI: callback,
    SIMPLE_POST_WORDPRESS_CLIENT_ID: "123",
    SIMPLE_POST_WORDPRESS_CLIENT_SECRET: "wp-client-secret",
  });
  const provider = new WordPressAuthProvider({
    createState: () => "wp-state",
    resolveCallbackUrl: async (_context, _flags, authUrl) => {
      const authorization = new URL(authUrl);
      expect(authorization.origin + authorization.pathname).toBe("https://public-api.wordpress.com/oauth2/authorize");
      expect(authorization.searchParams.get("scope")).toBe("sites posts taxonomy media stats");
      expect(authorization.searchParams.get("client_secret")).toBeNull();
      return callback + "?code=example&state=wp-state";
    },
  });
  const paths = getExpectedCliPaths(await makeTempHome());
  const prompt = { interactive: false, log: jest.fn() } as never;
  const secretStore = createSecretStore(paths, { backend: "file-plain" }, prompt);
  const config = createEmptyCliConfig();
  config.storage = { backend: "file-plain" };
  const request = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ access_token: "private-token", blog_id: "42" }))
    .mockResolvedValueOnce(
      Response.json({
        ID: 42,
        URL: "https://site.wordpress.com/",
        name: "Site",
        capabilities: { publish_posts: true },
      }),
    );
  const result = await provider.login({ alias: "blog" }, { config, paths, prompt, secretStore });
  expect(request.mock.calls[0][0]).toBe("https://public-api.wordpress.com/oauth2/token");
  expect(result.wordpress.accounts[0]).toMatchObject({ alias: "blog", userId: "42", username: "site.wordpress.com" });
  expect(JSON.stringify(result)).not.toMatch(/private-token|wp-client-secret/u);
  await expect(new CredentialResolver(result, secretStore).resolveAccount("wordpress", "blog")).resolves.toMatchObject({
    postOptions: { wordpress: { credentials: { siteId: "42", accessToken: "private-token" } } },
  });
});
