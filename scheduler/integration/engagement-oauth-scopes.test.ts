jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());
jest.mock("@/lib/oauth/config", () => {
  const actual = jest.requireActual("@/lib/oauth/config");
  return {
    ...actual,
    getPlatformOAuthConfig: (...args: unknown[]) => {
      const config = actual.getPlatformOAuthConfig(...args);
      return config && { ...config, clientId: "client", clientSecret: "secret" };
    },
  };
});

import { NextRequest } from "next/server";

import { GET as connect } from "@/app/api/connect/[platform]/route";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";

import { ALL_FEATURES } from "./support/access-matrix";
import { connectAccount, createUser, removeUsers, setFileEnv } from "./support/harness";
import { TEST_USER_HEADER } from "./support/mocks";

/** Every server setting that adds permissions is on, so only the grant separates the two users. */
setFileEnv({
  GLOBAL_FEATURES: "ENGAGEMENT_ADVANCED",
  NEXT_PUBLIC_INSTAGRAM_FACEBOOK_LOGIN: "true",
  INSTAGRAM_STORY_REPLIES: "true",
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: "integration-webhook-token",
  SOCIAL_MENTION_PLATFORMS: "x,bluesky,threads,facebook,instagram,linkedin",
  NATIVE_POST_HISTORY_LINKEDIN_ENABLED: "true",
  NATIVE_POST_HISTORY_OAUTH_SCOPES: "video.list r_member_social r_organization_social",
});

const PLAIN = "scopes-plain";
const PILOT = "scopes-pilot";
const PLATFORMS = ["x", "instagram", "facebook", "linkedin", "threads", "tiktok", "youtube", "pinterest"];
const ADVANCED_SCOPES = [
  "instagram_business_manage_messages",
  "instagram_manage_comments",
  "instagram_manage_insights",
  "instagram_manage_messages",
  "pages_manage_metadata",
  "r_member_social",
  "r_organization_social",
  "rw_organization_admin",
  "threads_keyword_search",
  "threads_profile_discovery",
  "threads_manage_mentions",
  "w_organization_social_feed",
];

beforeAll(async () => {
  await removeUsers([PLAIN, PILOT]);
  for (const id of [PLAIN, PILOT]) {
    await createUser(id, { features: ALL_FEATURES.filter((f) => id === PILOT || f !== "ENGAGEMENT_ADVANCED") });
    for (const platform of PLATFORMS) await connectAccount(id, `${id}-${platform}`, platform);
    await prisma.connectedAccount.update({
      where: { id: `${id}-linkedin` },
      data: { platformAccountId: "urn:li:organization:1" },
    });
    await connectAccount(id, `${id}-page`, "instagram");
    await prisma.connectedAccount.update({
      where: { id: `${id}-page` },
      data: encryptConnectedAccountSecrets({ accessToken: "fixture", tokenMetadata: { instagramLogin: "facebook" } }),
    });
  }
});
afterAll(async () => {
  await removeUsers([PLAIN, PILOT]);
  await prisma.$disconnect();
});

/** Advanced permissions requested by any way to connect, reconnect or open the Inbox. */
async function advancedScopes(id: string) {
  const requests = PLATFORMS.flatMap((platform) => [
    [platform, ""],
    [platform, `reconnectAccountId=${id}-${platform}`],
    [platform, `inboxAccountId=${id}-${platform}`],
  ]);
  requests.push(
    ["instagram", "method=facebook"],
    ["instagram", `reconnectAccountId=${id}-page`],
    ["instagram", `inboxAccountId=${id}-page`],
  );
  const asked = new Set<string>();
  let redirects = 0;
  for (const [platform, query] of requests) {
    const request = new NextRequest(`http://localhost:3000/api/connect/${platform}?${query}`, {
      headers: { [TEST_USER_HEADER]: id },
    });
    const response = await connect(request, { params: Promise.resolve({ platform }) });
    const location = response.headers.get("location");
    if (!location) continue;
    redirects++;
    for (const scope of new URL(location).searchParams.get("scope")!.split(/[\s,]+/u)) asked.add(scope);
  }
  // Each platform must at least connect and reconnect, or the check proves nothing.
  expect(redirects).toBeGreaterThanOrEqual(PLATFORMS.length * 2);
  return ADVANCED_SCOPES.filter((scope) => asked.has(scope));
}

it("never asks for extra permissions without ENGAGEMENT_ADVANCED", async () => {
  await expect(advancedScopes(PLAIN)).resolves.toEqual([]);
  await expect(advancedScopes(PILOT)).resolves.toEqual(ADVANCED_SCOPES);
});
