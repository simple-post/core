import axios from "axios";

import { listNativePosts } from "../src/native-posts";

const since = new Date("2026-10-01T00:00:00Z");
const until = new Date("2026-10-31T00:00:00Z");
const time = "2026-10-15T12:00:00Z";
const account = { accountId: "test", platformAccountId: "123", accessToken: "fixture" };
afterEach(() => jest.restoreAllMocks());

it("bounds both ends and the provider-side page size on X, counting every returned row", async () => {
  const read = jest.spyOn(axios, "get").mockResolvedValue({
    data: {
      meta: { next_token: "next" },
      data: [
        { id: "1", text: "latest", created_at: time },
        { id: "2", text: "old", created_at: "2020-01-01" },
      ],
    },
  });
  const result = await listNativePosts({ ...account, platform: "x" }, since, 8, undefined, until);
  expect(read).toHaveBeenCalledWith(
    "https://api.x.com/2/users/123/tweets",
    expect.objectContaining({
      params: expect.objectContaining({
        max_results: 8,
        start_time: since.toISOString(),
        end_time: until.toISOString(),
      }),
    }),
  );
  expect(result.fetched).toBe(2);
  expect(result.posts.map((post) => post.id)).toEqual(["1"]);
  await expect(listNativePosts({ ...account, platform: "x" }, since, 4)).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
});

it.each([
  [
    "facebook",
    {
      data: [{ id: "1", message: "body", created_time: time }],
      paging: { next: "untrusted", cursors: { after: "next" } },
    },
  ],
  [
    "instagram",
    {
      data: [{ id: "1", caption: "body", timestamp: time }],
      paging: { next: "untrusted", cursors: { after: "next" } },
    },
  ],
  [
    "threads",
    { data: [{ id: "1", text: "body", timestamp: time }], paging: { next: "untrusted", cursors: { after: "next" } } },
  ],
  ["pinterest", { items: [{ id: "1", description: "body", created_at: time }], bookmark: "next" }],
  [
    "linkedin",
    {
      elements: [{ id: "1", commentary: "body", lifecycleState: "PUBLISHED", publishedAt: Date.parse(time) }],
      paging: { links: [{ rel: "next", href: "/rest/posts?start=50" }] },
    },
  ],
  ["forem", [{ id: "1", title: "body", published_at: time }]],
] as const)("reads %s posts and consumes only its continuation token", async (platform, data) => {
  jest.spyOn(axios, "get").mockResolvedValue({ data });
  const page = await listNativePosts({ ...account, platform }, since, 50, undefined, until);
  expect(page.posts).toEqual([expect.objectContaining({ id: "1", body: "body" })]);
  const nextTokens: Record<string, string | undefined> = { forem: undefined, linkedin: "50" };
  const expectedCursor = platform in nextTokens ? nextTokens[platform] : "next";
  expect(page.cursor).toBe(expectedCursor);
});

it("uses TikTok's public video cursor and maximum of twenty", async () => {
  const read = jest.spyOn(axios, "post").mockResolvedValue({
    data: {
      error: { code: "ok" },
      data: {
        videos: [{ id: "1", video_description: "body", create_time: Date.parse(time) / 1000 }],
        has_more: true,
        cursor: 42,
      },
    },
  });
  const page = await listNativePosts({ ...account, platform: "tiktok" }, since, 50, "60", until);
  expect(read).toHaveBeenCalledWith(
    expect.stringContaining("/v2/video/list/"),
    { cursor: 60, max_count: 20 },
    expect.anything(),
  );
  expect(page.cursor).toBe("42");
  expect(page.posts[0].id).toBe("1");
});

it("reuses the YouTube uploads playlist between pages", async () => {
  const read = jest
    .spyOn(axios, "get")
    .mockResolvedValueOnce({ data: { items: [{ contentDetails: { relatedPlaylists: { uploads: "uploads" } } }] } })
    .mockResolvedValue({
      data: {
        items: [
          {
            status: { privacyStatus: "public" },
            snippet: { title: "body" },
            contentDetails: { videoId: "1", videoPublishedAt: time },
          },
        ],
        nextPageToken: "continue",
      },
    });
  const youtube = { ...account, platform: "youtube" };
  const first = await listNativePosts(youtube, since, 50, undefined, until);
  const second = await listNativePosts(youtube, since, 50, first.cursor, until);
  expect(second.posts[0].id).toBe("1");
  expect(read).toHaveBeenCalledTimes(3);
  expect(read.mock.calls[2][1]?.params).toMatchObject({ playlistId: "uploads", pageToken: "continue" });
});

it("imports original Bluesky posts, skipping reposts and retaining reply identifiers", async () => {
  const item = {
    uri: "at://did:plc:a/app.bsky.feed.post/1",
    cid: "bafy",
    author: { did: "did:plc:a", handle: "a.example" },
    record: { createdAt: time, text: "body" },
    indexedAt: time,
  };
  const read = jest.spyOn(axios, "get").mockResolvedValue({
    data: { feed: [{ post: item }, { post: item, reason: { indexedAt: time } }], cursor: "next" },
  });
  const page = await listNativePosts(
    { ...account, platform: "bluesky", platformAccountId: item.author.did },
    since,
    50,
    undefined,
    until,
  );
  expect(read.mock.calls[0][1]?.headers).toEqual({});
  expect(page.posts).toHaveLength(1);
  expect(page.posts[0].platformData).toEqual({ uri: item.uri, cid: item.cid });
});

it("encodes LinkedIn organization URNs for the Rest.li author finder", async () => {
  const read = jest.spyOn(axios, "get").mockResolvedValue({ data: { elements: [], paging: { links: [] } } });
  await listNativePosts({ ...account, platform: "linkedin", platformAccountId: "urn:li:organization:123" }, since, 50);
  expect(read.mock.calls[0][0]).toContain("author=urn%3Ali%3Aorganization%3A123");
});

it("reports a rejected 200 response when X returns no resources with an error", async () => {
  jest.spyOn(axios, "get").mockResolvedValue({ data: { errors: [{ detail: "account unavailable" }] } });
  await expect(listNativePosts({ ...account, platform: "x" }, since, 50, undefined, until)).rejects.toMatchObject({
    status: 200,
  });
});

it("retains the video id for matching Page deliveries", async () => {
  jest.spyOn(axios, "get").mockResolvedValue({
    data: {
      data: [
        {
          id: "123_456",
          message: "body",
          created_time: time,
          attachments: { data: [{ target: { id: "789" }, type: "video_inline" }] },
        },
      ],
    },
  });
  const page = await listNativePosts({ ...account, platform: "facebook" }, since, 50, undefined, until);
  expect(page.posts[0].platformData?.videoId).toBe("789");
});

it("uses the Facebook graph for Page-linked Instagram imports", async () => {
  const read = jest.spyOn(axios, "get").mockResolvedValue({ data: { data: [] } });
  await listNativePosts(
    { ...account, platform: "instagram", credentials: { graphApi: "facebook" } },
    since,
    50,
    undefined,
    until,
  );
  expect(read).toHaveBeenCalledWith("https://graph.facebook.com/v25.0/123/media", expect.anything());
});
