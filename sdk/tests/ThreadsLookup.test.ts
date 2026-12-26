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
  expect(result).toEqual({
    requests: 1,
    postsChecked: 0,
    profile: { username: "alice", name: "Alice", biography: "", profile_picture_url: "" },
  });
  expect(String(request.mock.calls[0][0])).toBe("https://graph.threads.com/v1.0/profile_lookup?username=alice");
});
it("browses public posts without exposing provider URLs or losing digits", async () => {
  request.mockResolvedValueOnce(
    response({
      data: [post],
      paging: { next: "https://example.org/?access_token=secret", cursors: { after: "next" } },
    }),
  );
  expect(await lookupThreads("fixture", { action: "posts", username: "alice" })).toMatchObject({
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
  const short = {
    maxPages: 3,
    action: "resolve" as const,
    username: "alice",
    permalink: "https://threads.com/t/ABC_123-xy",
  };
  expect(await lookupThreads("fixture", short)).toMatchObject({
    found: false,
    after: "c",
    reason: "page_limit",
    requests: 3,
  });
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
  expect(await lookupThreads("fixture", input)).toMatchObject({ found: false, after: null, reason: "not_found" });
});

it("automatically checks up to 500 posts by default and allows continuing to 1000 per call", async () => {
  for (const maxPages of [undefined, 20]) {
    const count = maxPages ?? 10;
    request.mockClear();
    for (let i = 0; i < count; i++)
      request.mockResolvedValueOnce(
        response({
          data: Array.from({ length: 50 }, () => ({ ...post, username: "bob" })),
          paging: { next: "more", cursors: { after: String(i) } },
        }),
      );
    expect(await lookupThreads("fixture", { ...input, maxPages })).toMatchObject({
      found: false,
      after: String(count - 1),
      reason: "page_limit",
      requests: count,
      postsChecked: count * 50,
    });
    expect(request).toHaveBeenCalledTimes(count);
    expect(String(request.mock.calls[0][0])).toContain("limit=50");
  }
  for (const maxPages of [0, -1, 1.2, 21])
    await expect(lookupThreads("fixture", { ...input, maxPages })).rejects.toThrow("page limit");
});

it.each([
  [429, 1, "rate_limited"],
  [400, 4, "rate_limited"],
  [403, 200, "provider_restricted"],
  [401, 190, "reconnect_required"],
  [500, 1, "provider_error"],
] as const)("returns a sanitized reason for HTTP %i with code %i", async (status, code, reason) => {
  request
    .mockResolvedValueOnce(response({ data: [], paging: { next: "more", cursors: { after: "second" } } }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code, message: "sensitive" } }), { status }));
  expect(await lookupThreads("fixture", input)).toEqual({
    found: false,
    reason,
    after: "second",
    requests: 2,
    postsChecked: 0,
  });
});

it("stops a paging cycle without treating it as an exhausted profile", async () => {
  for (const after of ["a", "b", "a"])
    request.mockResolvedValueOnce(response({ data: [], paging: { next: "more", cursors: { after } } }));
  expect(await lookupThreads("fixture", input)).toMatchObject({
    found: false,
    reason: "invalid_cursor",
    after: null,
    requests: 3,
  });
});
it("returns a resumable timeout instead of reporting a miss", async () => {
  request.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
  expect(await lookupThreads("fixture", { ...input, after: "retry" })).toMatchObject({
    found: false,
    reason: "timeout",
    after: "retry",
    requests: 1,
  });
});
