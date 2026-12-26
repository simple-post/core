jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());

import { prisma } from "@/lib/prisma";
import { modernRequest, POST } from "@/tests/mcp-request";

import { ALL_FEATURES, blockNetwork } from "./support/access-matrix";
import { connectAccount, createUser, mcp, mintMcpToken, removeUsers, setFileEnv, web } from "./support/harness";

/** Every server setting is on, so only the ENGAGEMENT_ADVANCED grant separates the two users. */
setFileEnv({
  GLOBAL_FEATURES: "ENGAGEMENT_ADVANCED",
  FACEBOOK_PAGE_SEARCH: "true",
  LINKEDIN_MENTION_LOOKUP: "true",
  INSTAGRAM_STORY_REPLIES: "true",
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: "integration-webhook-token",
  SOCIAL_MENTION_PLATFORMS: "bluesky,threads,facebook,instagram",
});

const PLAIN = "gate-plain";
const PILOT = "gate-pilot";
const PLATFORMS = ["x", "instagram", "facebook", "linkedin", "threads", "bluesky"];
const TOOLS = ["lookup_threads", "list_social_monitors", "lookup_mention_candidates", "manage_social_monitor"];
const TRACES =
  /ENGAGEMENT_ADVANCED|lookup_threads|social_monitor|mention_candidates|facebookMentions|facebookTags|instagramTags|linkedinMentions|taggedUserIds|nativeHistory|story_reply|outboundMentions|mentionLookup|account mentions/i;
const tokens: Record<string, string> = {};

beforeAll(async () => {
  blockNetwork();
  await removeUsers([PLAIN, PILOT]);
  for (const id of [PLAIN, PILOT]) {
    await createUser(id, { features: ALL_FEATURES.filter((f) => id === PILOT || f !== "ENGAGEMENT_ADVANCED") });
    for (const platform of PLATFORMS) await connectAccount(id, `${id}-${platform}`, platform, { username: platform });
    tokens[id] = await mintMcpToken(id);
  }
});
afterAll(async () => {
  await removeUsers([PLAIN, PILOT]);
  await prisma.$disconnect();
});

/** Everything SimplePost tells this user, through the web API and to connected agents. */
async function visibleTo(id: string) {
  const agent = mcp(tokens[id]);
  const discover = await POST(modernRequest("server/discover", {}, tokens[id]));
  return JSON.stringify([
    await discover.text(),
    await agent.listTools(),
    await agent.raw("list_accounts"),
    await agent.raw("list_inbox_items"),
    await web(id).request("GET", "/api/v1/accounts"),
    await web(id).request("GET", "/api/v1/features"),
    await web(id).request("GET", "/api/v1/social/inbox"),
  ]);
}

it("shows no trace of advanced engagement without the grant, even if GLOBAL_FEATURES lists it", async () => {
  expect(TRACES.exec(await visibleTo(PLAIN))?.[0]).toBeUndefined();
  const pilot = await visibleTo(PILOT);
  for (const name of [...TOOLS, "facebookMentions", "taggedUserIds", "nativeHistory", "ENGAGEMENT_ADVANCED"])
    expect(pilot).toContain(name);
});

it("answers direct requests like routes and tools that do not exist", async () => {
  const routes = [
    ["GET", "/api/v1/social/monitors"],
    ["POST", "/api/v1/social/monitors", { action: "list" }],
    ["GET", `/api/v1/accounts/${PLAIN}-linkedin/mention-candidates?q=alex`],
    ["GET", `/api/v1/accounts/${PLAIN}-instagram/native-posts`],
    ["POST", `/api/v1/accounts/${PLAIN}-instagram/native-posts/scan`, {}],
  ] as const;
  for (const [method, url, body] of routes) {
    const { status, body: answer } = await web(PLAIN).request(method, url, body);
    expect({ url, status, error: answer.error }).toEqual({ url, status: 404, error: "Resource not found" });
  }
  for (const name of TOOLS) {
    const result = await mcp(tokens[PLAIN]).raw(name);
    expect(result.protocolError?.message).toBe(`Tool ${name} not found`);
  }
  await expect(web(PILOT).get("/api/v1/social/monitors")).resolves.toBeDefined();
});

it("limits a grant to its listed platforms", async () => {
  await prisma.userFeature.update({
    where: { userId_feature: { userId: PILOT, feature: "ENGAGEMENT_ADVANCED" } },
    data: { restrictPlatforms: true, platforms: ["x"] },
  });
  const seen = await visibleTo(PILOT);
  expect(seen).toContain("taggedUserIds");
  expect(seen).not.toMatch(/lookup_threads|facebookMentions|instagramTags|linkedinMentions/);
});
