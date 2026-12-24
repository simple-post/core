/**
 * Module mocks shared by the web ↔ MCP integration suites. jest.mock is hoisted
 * per file, so each test file declares the mocks itself and uses these factories:
 *
 *   jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
 *   jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
 *   jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
 *   jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());
 */
export const TEST_USER_HEADER = "x-integration-user";

/**
 * Better Auth reads a signed cookie. Tests replace only that lookup, so the real
 * `requireAuth` middleware still runs its billing and permission checks.
 * Better Auth itself is ESM and is not loaded.
 */
export function authModule() {
  const getSession = async ({ headers }: { headers: Headers }) => {
    const id = headers.get(TEST_USER_HEADER);
    if (!id) return null;
    return {
      user: { id, name: id, email: `${id}@example.invalid`, image: null, emailVerified: true },
      session: { id: `browser-${id}`, userId: id, token: "browser", expiresAt: new Date(Date.now() + 86_400_000) },
    };
  };
  return { auth: { api: { getSession } } };
}

/** Fixture accounts carry fake tokens; skip provider refreshes and report healthy credentials. */
export function credentialHealthModule() {
  return {
    ...jest.requireActual("@/lib/oauth/credential-health"),
    refreshConnectedAccountIfNeeded: async (account: unknown) => ({ account }),
    getCredentialIssuesForPublishTime: async () => [],
  };
}

/** No test publishes to a social network. Provider calls are jest.fn() and fail loudly if reached unmocked. */
export function sdkModule() {
  return {
    ...jest.requireActual("@simple-post/sdk"),
    post: jest.fn(async () => {
      throw new Error("Integration tests must not publish; mock post() in the test that needs it");
    }),
    likeSocialItem: jest.fn(),
    replyToSocialComment: jest.fn(),
    listSocialPostComments: jest.fn(),
    listSocialPostQuotes: jest.fn(),
  };
}

/** Route handlers run outside a Next.js request scope, where after() is unavailable. */
export function nextServerModule() {
  return { ...jest.requireActual("next/server"), after: jest.fn() };
}
