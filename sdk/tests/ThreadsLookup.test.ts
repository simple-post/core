import { lookupThreads } from "../src/social/discovery";

const post = {
  id: "18012345678901234567",
  username: "alice",
  permalink: "https://www.threads.com/@alice/post/ABC_123-xy",
  text: "hello",
};
const input = { action: "resolve" as const, permalink: "https://threads.net/@Alice/post/ABC_123-xy/?share=1" };
const request = jest.spyOn(globalThis, "fetch");
const response = (data: unknown) => new Response(JSON.stringify(data));
beforeEach(() => {
  request.mockReset().mockRejectedValue(new Error("Unexpected request"));
});
afterAll(() => request.mockRestore());

it("looks up an exact public handle and strips unknown fields", async () => {
  request.mockResolvedValueOnce(response({ username: "alice", name: "Alice", secret: "ignore" }));
  const result = await lookupThreads("fixture", { action: "profile", username: "@Alice" });
  expect(result).toEqual({ profile: { username: "alice", name: "Alice", biography: "", profile_picture_url: "" } });
  expect(String(request.mock.calls[0][0])).toBe("https://graph.threads.com/v1.0/profile_lookup?username=alice");
});
it("browses public posts without exposing provider URLs or losing digits", async () => {
  request.mockResolvedValueOnce(
    response({
      data: [post],
      paging: { next: "https://example.org/?access_token=secret", cursors: { after: "next" } },
    }),
  );
  expect(await lookupThreads("fixture", { action: "posts", username: "alice" })).toEqual({
    posts: [{ postId: post.id, username: "alice", permalink: post.permalink, text: "hello", timestamp: "" }],
    after: "next",
  });
});
it("matches case-sensitive codes across domains and ignores unrelated authors", async () => {
  request
    .mockResolvedValueOnce(
      response({
        data: [
          { ...post, id: "1", username: "bob" },
          { ...post, id: "2", permalink: post.permalink.toLowerCase() },
        ],
        paging: { next: "https://example.org", cursors: { after: "page2" } },
      }),
    )
    .mockResolvedValueOnce(response({ data: [post] }));
  expect(await lookupThreads("fixture", input)).toMatchObject({ found: true, postId: post.id });
  const [url, options] = request.mock.calls[1];
  expect(String(url)).toMatch(/^https:\/\/graph\.threads\.com\/v1\.0\/profile_posts\?.*after=page2$/u);
  expect(options).toMatchObject({ headers: { Authorization: "Bearer fixture" }, redirect: "error", cache: "no-store" });
});
it("bounds paging and supports continuing a short link with a known author", async () => {
  for (const after of ["a", "b", "c"])
    request.mockResolvedValueOnce(response({ data: [], paging: { next: "more", cursors: { after } } }));
  const short = { action: "resolve" as const, username: "alice", permalink: "https://threads.com/t/ABC_123-xy" };
  expect(await lookupThreads("fixture", short)).toEqual({ found: false, after: "c" });
  request.mockResolvedValueOnce(response({ data: [post] }));
  expect(await lookupThreads("fixture", { ...short, after: "c" })).toMatchObject({ found: true, postId: post.id });
});
it("does not invent an ID or issue requests for invalid links", async () => {
  for (const permalink of [
    "https://threads.com.evil/@alice/post/X",
    "https://threads.com/t/X",
    "https://threads.com/@alice/post/../../X",
  ])
    await expect(lookupThreads("fixture", { ...input, permalink })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(response({ data: [] }));
  expect(await lookupThreads("fixture", input)).toEqual({ found: false, after: null });
});
