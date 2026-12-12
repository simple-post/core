import {
  GitHubPublisher,
  post,
  verifyGitHubConnection,
  likeSocialItem,
  replyToSocialComment,
  listSocialPostComments,
  validateContentForPlatform,
} from "../src";

const credentials = { repository: "owner/repo", category: "news", accessToken: "secret" };
const repository = {
  id: "R1",
  nameWithOwner: "owner/repo",
  isPrivate: false,
  isArchived: false,
  hasDiscussionsEnabled: true,
  discussionCategory: { name: "News", slug: "news", id: "C1" },
  discussions: { totalCount: 8 },
  watchers: { totalCount: 13 },
  stargazerCount: 50,
};
const dest = { repository, viewer: { login: "user", id: "U1" } };
const options = { github: { credentials } };
const root = {
  id: "D1",
  locked: false,
  closed: false,
  viewerDidAuthor: true,
  repository,
  category: repository.discussionCategory,
};
const item = {
  id: "A1",
  bodyText: "Hello",
  author: { login: "reader" },
  isMinimized: false,
  deletedAt: null,
  viewerCanReact: true,
  replies: { totalCount: 1 },
  reactions: { totalCount: 5, viewerHasReacted: true },
};
const account = {
  accountId: "account",
  platform: "github",
  platformAccountId: "R1:C1:U1",
  credentials,
  accessToken: credentials.accessToken,
};
const request = jest.fn() as jest.MockedFunction<typeof fetch>;
const original = globalThis.fetch;
const respond = (data: unknown) => request.mockResolvedValueOnce(Response.json({ data }));
const body = () => JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body));
beforeEach(() => {
  globalThis.fetch = request;
  request.mockReset();
});
afterEach(() => {
  globalThis.fetch = original;
});

it("resolves one public repository, category and actor and rejects a replaced category", async () => {
  respond(dest);
  respond(dest);
  respond({ ...dest, repository: { ...repository, isPrivate: true } });
  await expect(verifyGitHubConnection(credentials)).resolves.toMatchObject({
    id: "R1:C1:U1",
    metadata: { repositoryId: "R1", categoryId: "C1", actorId: "U1" },
  });
  await expect(verifyGitHubConnection({ ...credentials, categoryId: "other" })).rejects.toThrow();
  await expect(verifyGitHubConnection(credentials)).rejects.toThrow();
  expect(request.mock.calls[0]).toMatchObject([
    "https://api.github.com/graphql",
    { redirect: "error", headers: { Authorization: "Bearer secret" } },
  ]);
});
it("sends Markdown through variables and saves the discussion node ID", async () => {
  respond(dest);
  respond(dest);
  respond({ createDiscussion: { discussion: { id: "D1", url: "https://github.com/owner/repo/discussions/1" } } });
  const text = "# News\nOur release";
  const result = await post({ platforms: ["github"], content: { text }, options });
  expect(result.get("github")).toMatchObject({ id: "D1" });
  expect(body().variables.input).toEqual({ repositoryId: "R1", categoryId: "C1", title: "News", body: text });
});
it("rejects unsupported uploads and audience settings before writing", async () => {
  expect(
    validateContentForPlatform("github", { text: "Hi", media: [{ type: "image", path: "abc.png" }] }).isValid,
  ).toBe(false);
  const github = { credentials, published: false };
  const result = await post({ platforms: ["github"], content: { text: "Restricted" }, options: { github } });
  expect(result.get("github")?.error).toBe("INVALID_CONTENT");
  expect(request).not.toHaveBeenCalled();
});
it("reads native counters and never leaks GraphQL errors", async () => {
  const publisher = new GitHubPublisher(options);
  respond({ node: { ...root, reactions: { totalCount: 2 }, comments: { totalCount: 4 }, upvoteCount: 7 } });
  respond(dest);
  await expect(publisher.getPostAnalytics([{ postId: "D1" }])).resolves.toMatchObject({
    results: [{ metrics: { likes: 2, comments: 4 }, platformMetrics: { upvotes: 7 } }],
  });
  await expect(publisher.getAccountAnalytics()).resolves.toMatchObject({
    metrics: { followers: 13, posts: 8 },
    platformMetrics: { stars: 50 },
  });
  request.mockResolvedValueOnce(Response.json({ errors: [{ type: "RATE_LIMITED", message: "secret" }] }));
  const result = await publisher.getPostAnalytics([{ postId: "D1" }]);
  expect(result.results[0].status).toBe("rate_limited");
  expect(JSON.stringify(result)).not.toContain("secret");
});
it("pages nested replies, keeps the parent through a hosted round trip, and likes the selected reply", async () => {
  const pageInfo = { hasNextPage: false };
  respond({ node: { ...root, comments: { nodes: [item], pageInfo } } });
  const first = await listSocialPostComments(account, { nativePostId: "D1" });
  if (!first.ok) throw new Error(first.error.code);
  expect(first.data.data[0]).toMatchObject({ nativeId: "A1", liked: true, replyCount: 1 });
  expect(first.data.nextCursor).toBeDefined();
  const reply = { ...item, id: "B2", replyTo: { id: "A1" } };
  respond({ node: { ...item, discussion: root, replies: { nodes: [reply], pageInfo } } });
  const second = await listSocialPostComments(account, { nativePostId: "D1" }, { cursor: first.data.nextCursor });
  if (!second.ok) throw new Error(second.error.code);
  const target = { ...second.data.data[0], parentNativeId: undefined };
  expect(target.replyTarget).toEqual({ parent: "A1" });
  respond({ node: { ...reply, discussion: root } });
  respond({ addDiscussionComment: { comment: { id: "B3" } } });
  await expect(replyToSocialComment({ account, target, text: "Thanks!" })).resolves.toMatchObject({ ok: true });
  expect(body().variables.input).toMatchObject({ replyToId: "A1", discussionId: "D1", body: "Thanks!" });
  respond({ node: { ...reply, discussion: root } });
  respond({ addReaction: { subject: { id: "B2" } } });
  await expect(likeSocialItem({ account, target })).resolves.toMatchObject({ ok: true });
  expect(body().variables.id).toBe("B2");
});
it("refuses a moved discussion and treats interrupted writes as uncertain", async () => {
  const target = { nativeId: "A1", nativePostId: "D1", body: "Hi", canReply: true };
  respond({ node: { ...item, discussion: { ...root, category: { slug: "other" } } } });
  await expect(replyToSocialComment({ account, target, text: "Hi" })).resolves.toMatchObject({
    ok: false,
    error: { code: "not_found" },
  });
  expect(request).toHaveBeenCalledTimes(1);
  respond({ node: { ...item, discussion: root } });
  request.mockRejectedValueOnce(new Error("secret"));
  await expect(replyToSocialComment({ account, target, text: "Hi" })).resolves.toMatchObject({
    ok: false,
    error: { code: "uncertain" },
  });
});
