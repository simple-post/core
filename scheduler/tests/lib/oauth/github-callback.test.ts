import { verifyGitHubConnection } from "@simple-post/sdk";

import { handleGitHubCallback } from "@/lib/oauth/callbacks/github";
import { createOAuthState, verifyOAuthState } from "@/lib/oauth/state";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({ verifyGitHubConnection: jest.fn() }));

it("requires a signed destination and retains the verified identity and rotating tokens", async () => {
  const githubTarget = { repository: "org/repo", category: "news" };
  const ctx = {
    userId: "user",
    platform: "github",
    baseURL: "https://example.test",
    accessToken: "access",
    refreshToken: "refresh",
    scope: undefined,
    expiresIn: 28_800,
    tokenData: { refresh_token_expires_in: 15_700_000 },
    tokenMetadata: null,
  };
  await expect(handleGitHubCallback(ctx)).rejects.toThrow();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
  const state = verifyOAuthState(createOAuthState("user", "github", undefined, undefined, undefined, { githubTarget }));
  expect(state.githubTarget).toEqual(githubTarget);
  const metadata = { ...githubTarget, repositoryId: "R", categoryId: "C", actorId: "U" };
  jest
    .mocked(verifyGitHubConnection)
    .mockResolvedValue({ metadata, id: "R:C:U", username: "viewer", displayName: "News" });
  await handleGitHubCallback({ ...ctx, githubTarget: state.githubTarget });
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      platformAccountId: "R:C:U",
      accessToken: "access",
      refreshToken: "refresh",
      expiresAt: expect.any(Date),
      tokenMetadata: expect.objectContaining(metadata),
    }),
  );
});
