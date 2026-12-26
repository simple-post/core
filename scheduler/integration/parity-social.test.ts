jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());

import { likeSocialItem, replyToSocialComment } from "@simple-post/sdk";

import type { AnalyticsSummary } from "@/lib/post-analytics/query";
import { ensureAnalyticsRowsForUser } from "@/lib/post-analytics/service";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { appAnalyticsSummary, type AnalyticsAppDetails } from "@/mcp-ui/extensions/analytics-summary";

import { connectAccount, createUser, mcp, mintMcpToken, removeUsers, web } from "./support/harness";

const FEED = "pl-social-feed";
const INBOX = "pl-social-inbox";
const ANALYTICS = "pl-social-analytics";
const SETTINGS = "pl-social-settings";
const NEWS = "pl-social-news";
const USERS = [FEED, INBOX, ANALYTICS, SETTINGS, NEWS];

const tokens: Record<string, string> = {};
const client = (userId: string) => mcp(tokens[userId]);

beforeAll(async () => {
  await removeUsers(USERS);
  // Nothing here may reach the network; provider calls are SDK mocks.
  jest.spyOn(global, "fetch").mockImplementation(async (input) => {
    throw new Error(`Unexpected network call: ${String(input)}`);
  });
  await createUser(FEED, { features: ["FEED"] });
  await createUser(INBOX, { features: ["SOCIAL_INBOX"] });
  await createUser(ANALYTICS, { features: ["POST_ANALYTICS"] });
  await createUser(SETTINGS, { features: ["PLUGIN_EXTENSIONS"] });
  await createUser(NEWS);
  for (const id of USERS) tokens[id] = await mintMcpToken(id);
});

afterAll(async () => {
  await removeUsers(USERS);
  jest.restoreAllMocks();
  await prisma.$disconnect();
});

beforeEach(() => {
  jest.mocked(likeSocialItem).mockReset();
  jest.mocked(replyToSocialComment).mockReset();
});

// ---------------------------------------------------------------------------
// Feed
// ---------------------------------------------------------------------------

type FeedItem = {
  id: string;
  platform: string;
  seen: boolean;
  content: { text: string; author: { username?: string } };
  actions: { like: boolean; reply: boolean };
  like: { liked: boolean; status: string | null };
  reply: { status: string; body: string } | null;
};
type FeedPage = { unreadCount: number; unread: FeedItem[]; history: FeedItem[] };
type FeedStatus = { unreadCount: number; total: number; latestPublishedAt: string | null };

function feedPost(id: string, publishedAt: string) {
  return {
    platform: "x",
    postId: id,
    url: `https://x.com/someone/status/${id}`,
    publishedAt,
    author: { displayName: "Someone", username: "someone" },
    text: `Feed post ${id}`,
  };
}

describe("Feed", () => {
  beforeAll(async () => {
    await prisma.connectedAccount.create({
      data: {
        id: "pl-social-feed-x",
        userId: FEED,
        platform: "twitter",
        platformAccountId: "pl-social-feed-x-native",
        username: "me",
        scope: "tweet.read tweet.write users.read like.read like.write offline.access",
        ...encryptConnectedAccountSecrets({ accessToken: "fixture" }),
      },
    });
  });

  it("shows an agent-added post in the web Feed with the same id, content and actions", async () => {
    const added = await client(FEED).call<{ id: string; actions: FeedItem["actions"]; unreadCount: number }>(
      "add_feed_post",
      feedPost("9001", "2026-12-01T10:00:00Z"),
    );
    const page = await web(FEED).get<FeedPage>("/api/feed");
    const item = page.unread.find((entry) => entry.id === added.id);
    expect(item).toMatchObject({
      platform: "x",
      seen: false,
      content: { text: "Feed post 9001", author: { username: "someone" } },
      actions: added.actions,
    });
    expect(page.unreadCount).toBe(added.unreadCount);
  });

  it("reflects web seen in get_feed_status, while likes and comments leave its counts unchanged", async () => {
    const first = await client(FEED).call<{ id: string }>("add_feed_post", feedPost("9101", "2026-12-02T10:00:00Z"));
    const second = await client(FEED).call<{ id: string }>("add_feed_post", feedPost("9102", "2026-12-03T10:00:00Z"));
    const before = await client(FEED).call<FeedStatus>("get_feed_status");
    expect(before).toMatchObject({ latestPublishedAt: "2026-12-03T10:00:00.000Z" });

    await web(FEED).post(`/api/feed/items/${first.id}/seen`);
    const afterSeen = await client(FEED).call<FeedStatus>("get_feed_status");
    expect(afterSeen).toEqual({ ...before, unreadCount: before.unreadCount - 1 });
    const unread = await web(FEED).get<{ unreadCount: number }>("/api/feed/unread");
    expect(unread.unreadCount).toBe(afterSeen.unreadCount);

    jest.mocked(likeSocialItem).mockResolvedValue({ ok: true, data: {} } as never);
    jest.mocked(replyToSocialComment).mockResolvedValue({
      ok: true,
      data: { nativeId: "9999", nativeUrl: "https://x.com/me/status/9999", createdAt: new Date().toISOString() },
    } as never);
    expect(
      await web(FEED).post<FeedItem>(`/api/feed/items/${second.id}/like`, { accountId: "pl-social-feed-x" }),
    ).toMatchObject({
      like: { liked: true, status: "sent" },
    });
    expect(
      await web(FEED).post<FeedItem>(`/api/feed/items/${second.id}/reply`, {
        body: "Nice post",
        accountId: "pl-social-feed-x",
      }),
    ).toMatchObject({ reply: { status: "sent", body: "Nice post" } });
    expect(likeSocialItem).toHaveBeenCalledTimes(1);
    expect(replyToSocialComment).toHaveBeenCalledTimes(1);

    // CURRENT BEHAVIOR (decision pending): get_feed_status exposes only counts, so agents cannot see
    // that the user liked or commented; acting on a post does not mark it seen. Should it?
    expect(await client(FEED).call<FeedStatus>("get_feed_status")).toEqual(afterSeen);
    const page = await web(FEED).get<FeedPage>("/api/feed");
    expect(page.unread.find((entry) => entry.id === second.id)).toMatchObject({
      seen: false,
      like: { liked: true },
      reply: { status: "sent", body: "Nice post" },
    });
  });
});

// ---------------------------------------------------------------------------
// Social inbox
// ---------------------------------------------------------------------------

type InboxItem = {
  id: string;
  platform: string;
  liked: boolean;
  likeStatus?: string;
  reply?: { status: string; body: string };
};
type InboxPage = { items: InboxItem[]; accounts: { id: string }[] };

describe("Social inbox", () => {
  const items = {
    webActs: "pl-social-inbox-web",
    mcpActs: "pl-social-inbox-mcp",
    youtube: "pl-social-inbox-yt",
  };

  beforeAll(async () => {
    const fixtures = [
      ["pl-social-inbox-bsky", "bluesky", [items.webActs, items.mcpActs]],
      ["pl-social-inbox-channel", "youtube", [items.youtube]],
    ] as const;
    for (const [accountId, platform, itemIds] of fixtures) {
      await connectAccount(INBOX, accountId, platform, { username: accountId });
      const post = await prisma.post.create({
        data: {
          userId: INBOX,
          status: "published",
          publishedAt: new Date("2026-12-01T10:00:00Z"),
          message: `Published on ${platform}`,
          accounts: { connect: { id: accountId } },
          accountResults: { [accountId]: { accountId, platform, success: true, postId: `${accountId}-post` } },
        },
      });
      for (const [index, itemId] of itemIds.entries())
        await prisma.socialActivityItem.create({
          data: {
            id: itemId,
            userId: INBOX,
            accountId,
            postId: post.id,
            platform,
            kind: "comment",
            nativeId: `${itemId}-native`,
            nativePostId: `${accountId}-post`,
            body: `Comment ${itemId}`,
            eventAt: new Date(Date.UTC(2026, 11, 2, 10, index)),
            canReply: true,
            canLike: true,
          },
        });
    }
    jest.mocked(replyToSocialComment).mockResolvedValue({
      ok: true,
      data: { nativeId: "reply-native", nativeUrl: "https://bsky.app/profile/me/post/reply" },
    } as never);
  });

  async function mcpItems() {
    const { items } = await client(INBOX).call<InboxPage>("list_inbox_items");
    return items;
  }
  async function webItems() {
    const { items } = await web(INBOX).get<InboxPage>("/api/v1/social/inbox");
    return items;
  }
  const byId = (list: InboxItem[], id: string) => list.find((item) => item.id === id);

  it("shows a web like and reply as liked and replied through list_inbox_items", async () => {
    jest.mocked(likeSocialItem).mockResolvedValue({ ok: true, data: {} } as never);
    jest.mocked(replyToSocialComment).mockResolvedValue({
      ok: true,
      data: { nativeId: "web-reply-native", nativeUrl: "https://bsky.app/profile/me/post/web" },
    } as never);
    expect(await web(INBOX).put(`/api/v1/social/items/${items.webActs}/like`)).toMatchObject({ liked: true });
    expect(
      await web(INBOX).post(`/api/v1/social/items/${items.webActs}/reply`, {
        body: "Thanks from the web",
        idempotencyKey: "pl-social-web-reply-1",
      }),
    ).toMatchObject({ status: "sent" });
    expect(byId(await mcpItems(), items.webActs)).toMatchObject({
      liked: true,
      likeStatus: "sent",
      reply: { status: "sent", body: "Thanks from the web" },
    });
  });

  it("shows an MCP like and reply as liked and replied in the web inbox", async () => {
    jest.mocked(likeSocialItem).mockResolvedValue({ ok: true, data: {} } as never);
    jest.mocked(replyToSocialComment).mockResolvedValue({
      ok: true,
      data: { nativeId: "mcp-reply-native", nativeUrl: "https://bsky.app/profile/me/post/mcp" },
    } as never);
    expect(await client(INBOX).call("like_inbox_item", { itemId: items.mcpActs })).toMatchObject({ liked: true });
    expect(
      await client(INBOX).call("reply_to_inbox_item", {
        itemId: items.mcpActs,
        body: "Thanks from the agent",
        idempotencyKey: "pl-social-mcp-reply-1",
      }),
    ).toMatchObject({ status: "sent" });
    const webItem = byId(await webItems(), items.mcpActs);
    expect(webItem).toMatchObject({
      liked: true,
      likeStatus: "sent",
      reply: { status: "sent", body: "Thanks from the agent" },
    });
    // Both clients serialize the item identically.
    expect(byId(await mcpItems(), items.mcpActs)).toEqual(webItem);
  });

  it("lists YouTube items and their account on the web but hides both from MCP", async () => {
    const webPage = await web(INBOX).get<InboxPage>("/api/v1/social/inbox");
    expect(byId(webPage.items, items.youtube)).toMatchObject({ platform: "youtube" });
    expect(webPage.accounts.map((account) => account.id)).toContain("pl-social-inbox-channel");

    const mcpPage = await client(INBOX).call<InboxPage>("list_inbox_items");
    expect(byId(mcpPage.items, items.youtube)).toBeUndefined();
    expect(mcpPage.accounts.map((account) => account.id)).not.toContain("pl-social-inbox-channel");
    expect(mcpPage.items.map((item) => item.id).sort()).toEqual([items.mcpActs, items.webActs].sort());
  });
});

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

describe("Analytics", () => {
  const account = "pl-social-analytics-bsky";
  // 05:00 UTC on 10 Dec is 21:00 on 9 Dec in Los Angeles.
  const lateEvening = new Date("2026-12-10T05:00:00Z");
  const midday = new Date("2026-12-10T20:00:00Z");

  beforeAll(async () => {
    await connectAccount(ANALYTICS, account, "bluesky", { username: "pl-analytics" });
    for (const [id, publishedAt] of [
      ["pl-social-analytics-evening", lateEvening],
      ["pl-social-analytics-midday", midday],
    ] as const)
      await prisma.post.create({
        data: {
          id,
          userId: ANALYTICS,
          status: "published",
          message: id,
          publishedAt,
          accounts: { connect: { id: account } },
          accountResults: {
            [account]: {
              accountId: account,
              platform: "bluesky",
              success: true,
              postId: `at://${id}`,
              completedAt: publishedAt.toISOString(),
            },
          },
        },
      });
    await ensureAnalyticsRowsForUser(ANALYTICS);
    const metrics = { status: "ok", fetchedAt: new Date(), nextRefreshAt: new Date("2099-01-01") };
    await prisma.postAnalytics.updateMany({
      where: { postId: "pl-social-analytics-evening" },
      data: { ...metrics, likes: 5, comments: 1, engagements: 6 },
    });
    await prisma.postAnalytics.updateMany({
      where: { postId: "pl-social-analytics-midday" },
      data: { ...metrics, likes: 10, comments: 2, engagements: 12 },
    });
  });

  async function both(from: string, to: string, timeZone?: string) {
    const params = new URLSearchParams({ from, to, granularity: "day", refresh: "none", compare: "false" });
    if (timeZone) params.set("timeZone", timeZone);
    const { summary: webSummary } = await web(ANALYTICS).get<{ summary: AnalyticsSummary }>(
      `/api/dashboard/analytics/summary?${params}`,
    );
    const result = await client(ANALYTICS).raw("get_analytics_summary", {
      from,
      to,
      ...(timeZone && { timeZone }),
      granularity: "day",
      refresh: "none",
      compare: false,
    });
    expect(result.isError).toBeFalsy();
    const details = result._meta?.["simplepost/app"] as AnalyticsAppDetails;
    expect(details.accountInsights).toEqual([expect.objectContaining({ accountId: account })]);
    const mcpSummary = appAnalyticsSummary(result.structuredContent?.summary as AnalyticsSummary, details);
    return { webSummary, mcpSummary };
  }

  const dayTotals = (summary: AnalyticsSummary) =>
    summary.timeline.map(({ start, posts, engagements }) => ({ start, posts, engagements }));

  it("reports the same totals and daily buckets on web and MCP when both default to UTC", async () => {
    const { webSummary, mcpSummary } = await both("2026-12-09", "2026-12-10");
    expect(webSummary.period).toMatchObject({ timeZone: "UTC", start: "2026-12-09T00:00:00.000Z" });
    expect(mcpSummary.period).toEqual(webSummary.period);
    expect(webSummary.totals).toMatchObject({ posts: 2, publications: 2, metrics: { likes: 15 }, engagements: 18 });
    expect(mcpSummary.totals).toEqual(webSummary.totals);
    expect(mcpSummary.byPlatform).toEqual(webSummary.byPlatform);
    expect(mcpSummary.byAccount).toEqual(webSummary.byAccount);
    expect(dayTotals(webSummary)).toEqual([
      { start: "2026-12-09T00:00:00.000Z", posts: 0, engagements: null },
      { start: "2026-12-10T00:00:00.000Z", posts: 2, engagements: 18 },
    ]);
    expect(dayTotals(mcpSummary)).toEqual(dayTotals(webSummary));
  });

  it("moves a late-evening post to the previous local day in a non-UTC timezone on both clients", async () => {
    const { webSummary, mcpSummary } = await both("2026-12-09", "2026-12-10", "America/Los_Angeles");
    expect(webSummary.period).toMatchObject({ timeZone: "America/Los_Angeles", start: "2026-12-09T08:00:00.000Z" });
    expect(mcpSummary.period).toEqual(webSummary.period);
    expect(dayTotals(webSummary)).toEqual([
      { start: "2026-12-09T08:00:00.000Z", posts: 1, engagements: 6 },
      { start: "2026-12-10T08:00:00.000Z", posts: 1, engagements: 12 },
    ]);
    expect(dayTotals(mcpSummary)).toEqual(dayTotals(webSummary));
    expect(mcpSummary.totals).toEqual(webSummary.totals);

    // A single local day excludes the other post on both clients.
    const oneDay = await both("2026-12-09", "2026-12-09", "America/Los_Angeles");
    expect(oneDay.webSummary.totals).toMatchObject({ posts: 1, engagements: 6 });
    expect(oneDay.mcpSummary.totals).toEqual(oneDay.webSummary.totals);
  });
});

// ---------------------------------------------------------------------------
// Publishing settings
// ---------------------------------------------------------------------------

type Preferences = {
  timeZone: string;
  calendarView: string;
  defaultAccountIds: string[];
  hasSavedDestinations: boolean;
};

describe("Publishing settings", () => {
  const [first, second, third] = ["pl-social-settings-x", "pl-social-settings-bsky", "pl-social-settings-li"];

  beforeAll(async () => {
    await connectAccount(SETTINGS, first, "x");
    await connectAccount(SETTINGS, second, "bluesky");
    await connectAccount(SETTINGS, third, "linkedin");
  });

  it("shows MCP settings changes in the web publishing preferences", async () => {
    await client(SETTINGS).call("update_simplepost_settings", {
      set: { timeZone: "Asia/Tokyo", calendarView: "month", defaultAccountIds: [third] },
    });
    expect(await web(SETTINGS).get<Preferences>("/api/v1/publishing-preferences")).toMatchObject({
      timeZone: "Asia/Tokyo",
      calendarView: "month",
      defaultAccountIds: [third],
      hasSavedDestinations: true,
    });
  });

  it("shows web preference changes in read_simplepost_settings", async () => {
    await web(SETTINGS).patch("/api/v1/publishing-preferences", {
      timeZone: "Europe/Berlin",
      calendarView: "day",
    });
    const settings = await client(SETTINGS).call<{ values: Record<string, unknown> }>("read_simplepost_settings");
    expect(settings.values).toEqual({ timeZone: "Europe/Berlin", calendarView: "day" });
  });

  it("starts an MCP working copy with the default accounts chosen on the web", async () => {
    await web(SETTINGS).patch("/api/v1/publishing-preferences", { defaultAccountIds: [second, first] });
    const editor = await client(SETTINGS).call<{ content: { accountIds: string[] } }>("start_post_editor_session");
    expect(editor.content.accountIds).toEqual([second, first]);
  });
});

// ---------------------------------------------------------------------------
// What's New and feedback
// ---------------------------------------------------------------------------

type WebWhatsNew = { unseenCount: number; seenAt: string | null };

describe("What's New and feedback", () => {
  beforeEach(async () => {
    // Every release note is newer than a user created in 2020.
    await prisma.user.update({
      where: { id: NEWS },
      data: { createdAt: new Date("2020-01-01T00:00:00Z"), whatsNewSeenAt: null, agentWhatsNewSeenAt: null },
    });
  });

  async function agentUnseen() {
    const { whats_new_unseen } = await client(NEWS).call<{ whats_new_unseen?: number }>("list_accounts");
    return whats_new_unseen;
  }

  it("keeps the agent's unseen news after the web panel is opened", async () => {
    const before = await web(NEWS).get<WebWhatsNew>("/api/v1/whats-new");
    expect(before.unseenCount).toBeGreaterThan(0);
    const agentBefore = await agentUnseen();
    expect(agentBefore).toBeGreaterThan(0);

    await web(NEWS).post("/api/v1/whats-new/seen");
    expect(await web(NEWS).get<WebWhatsNew>("/api/v1/whats-new")).toMatchObject({ unseenCount: 0 });
    expect(await agentUnseen()).toBe(agentBefore);
  });

  it("keeps the web's unseen news after an agent reads whats_new", async () => {
    const before = await web(NEWS).get<WebWhatsNew>("/api/v1/whats-new");
    const read = await client(NEWS).call<{ entries: unknown[]; whats_new_unseen: number }>("whats_new");
    expect(read.entries.length).toBeGreaterThan(0);
    expect(await agentUnseen()).toBe(0);
    expect(await web(NEWS).get<WebWhatsNew>("/api/v1/whats-new")).toMatchObject({
      unseenCount: before.unseenCount,
      seenAt: null,
    });
  });

  it("stores feedback from both clients attributed to the user", async () => {
    const fromWeb = await web(NEWS).request<{ id: string }>("POST", "/api/v1/feedback", {
      source: "support_form",
      category: "idea",
      comment: "Web feedback from pl-social",
    });
    expect(fromWeb.status).toBe(201);
    const fromAgent = await client(NEWS).call<{ id: string; received: boolean }>("submit_feedback", {
      category: "bug",
      message: "Agent feedback from pl-social",
    });
    expect(fromAgent.received).toBe(true);

    const rows = await prisma.feedback.findMany({
      where: { id: { in: [fromWeb.body.id, fromAgent.id] } },
      orderBy: { source: "asc" },
    });
    expect(rows).toMatchObject([
      { userId: NEWS, source: "mcp", category: "bug", comment: "Agent feedback from pl-social" },
      { userId: NEWS, source: "support_form", category: "idea", comment: "Web feedback from pl-social" },
    ]);
    expect(rows[0].context).toMatchObject({ clientPlatform: "agent", client: `client-${NEWS}` });
  });
});
