import { queryFor, searchSocialPosts } from "../src/social/discovery";
const account = { platform: "threads", platformAccountId: "12", accessToken: "test" };
afterEach(() => {
  jest.restoreAllMocks();
});
it("queries Threads by phrase and preserves the reply target", async () => {
  const fetcher = jest
    .spyOn(global, "fetch")
    .mockResolvedValue(Response.json({ data: [{ id: "456", text: "hello" }] }));
  expect(await searchSocialPosts(account, "two words")).toMatchObject([{ nativeId: "456", body: "hello" }]);
  const url = new URL(String(fetcher.mock.calls[0][0]));
  expect(url.searchParams.get("q")).toBe("two words");
  expect(url.searchParams.get("search_type")).toBe("RECENT");
  expect(url.searchParams.has("access_token")).toBe(false);
});
it("requires a Page for Instagram and resolves a single hashtag before fetching media", async () => {
  const fetcher = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(Response.json({ data: [{ id: "123" }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "45", caption: "post" }] }));
  const ig = { ...account, platform: "instagram" };
  await expect(searchSocialPosts(ig, "#Test")).rejects.toThrow("Facebook Page");
  expect(fetcher).not.toHaveBeenCalled();
  expect(
    await searchSocialPosts({ ...ig, tokenMetadata: { instagramLogin: "facebook" } }, "#Test", true),
  ).toMatchObject([{ nativeId: "45", body: "post" }]);
  expect(String(fetcher.mock.calls[0][0])).toContain("q=test");
  expect(String(fetcher.mock.calls[1][0])).toContain("123/top_media");
  expect(() => queryFor("instagram", "two words")).toThrow();
});
it("keeps the original Bluesky root when matching a nested reply", async () => {
  jest
    .spyOn(global, "fetch")
    .mockResolvedValue(
      Response.json({
        posts: [
          {
            uri: "parent",
            cid: "p",
            author: { handle: "test" },
            record: { reply: { root: { uri: "root", cid: "r" } } },
          },
        ],
      }),
    );
  expect(await searchSocialPosts({ ...account, platform: "bluesky" }, "hello")).toMatchObject([
    { target: { parentUri: "parent", parentCid: "p", rootUri: "root", rootCid: "r" } },
  ]);
});
it("bounds X results and handles empty searches", async () => {
  const fetcher = jest.spyOn(global, "fetch").mockResolvedValue(Response.json({ meta: { result_count: 0 } }));
  expect(await searchSocialPosts({ ...account, platform: "x" }, "example")).toEqual([]);
  expect(String(fetcher.mock.calls[0][0])).toContain("max_results=10");
});
it("never sends a token to DEV", async () => {
  const fetcher = jest.spyOn(global, "fetch").mockResolvedValue(Response.json([]));
  await searchSocialPosts({ ...account, platform: "forem" }, "#test");
  expect(fetcher.mock.calls[0][1]?.headers).toEqual({});
});
it("searches only videos on YouTube", async () => {
  const fetcher = jest.spyOn(global, "fetch").mockResolvedValue(Response.json({ items: [] }));
  await searchSocialPosts({ ...account, platform: "youtube" }, "hello");
  expect(String(fetcher.mock.calls[0][0])).toContain("type=video");
});
