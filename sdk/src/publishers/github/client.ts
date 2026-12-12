import { record, string, type JsonRecord } from "../../social/shared";

import type { GitHubOptionsWithCredentials } from "../../types/post";
export type GitHubCredentials = GitHubOptionsWithCredentials["credentials"];

const messages: Record<number, string> = {
  400: "GitHub rejected the request. Check the category and text.",
  401: "Reconnect the GitHub account.",
  403: "GitHub denied access. Check the app installation and Discussions permissions.",
  404: "The public repository, discussion or category is unavailable or has moved.",
  429: "GitHub rate limit reached. Try again later.",
};
export class GitHubError extends Error {
  readonly response: { status: number };
  constructor(status: number) {
    super(messages[status] ?? "GitHub did not confirm the request. Check the discussion before retrying.");
    this.response = { status };
  }
}
export function nodeId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9+_/=-]{1,160}$/u.test(value);
}
export async function graph(
  c: GitHubCredentials,
  query: string,
  variables: JsonRecord,
  signal?: AbortSignal,
): Promise<JsonRecord> {
  if (!c.accessToken || /\s/u.test(c.accessToken)) throw new GitHubError(401);
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      Authorization: `Bearer ${c.accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": "SimplePost",
      Accept: "application/vnd.github+json",
    },
    body: JSON.stringify({ query, variables }),
  }).catch(() => {
    throw new GitHubError(0);
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new GitHubError(
      response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")
        ? 429
        : response.status,
    );
  }
  const body = record(await response.json().catch(() => null));
  if (Array.isArray(body.errors) && body.errors.length > 0) {
    const code = record(body.errors[0]).type;
    const known: Record<string, number> = {
      FORBIDDEN: 403,
      UNAUTHORIZED: 401,
      NOT_FOUND: 404,
      RATE_LIMITED: 429,
      UNPROCESSABLE: 400,
    };
    throw new GitHubError(typeof code === "string" && Object.hasOwn(known, code) ? known[code] : 0);
  }
  const data = record(body.data);
  if (Object.keys(data).length === 0) throw new GitHubError(0);
  return data;
}

export async function destination(c: GitHubCredentials, signal?: AbortSignal) {
  if (
    !/^[a-z0-9-]{1,39}\/[a-z0-9_.-]{1,100}$/iu.test(c.repository) ||
    !c.category?.trim() ||
    c.category.length > 150 ||
    /[/?#\s]/u.test(c.category)
  )
    throw new GitHubError(400);
  const [owner, name] = c.repository.split("/");
  const data = await graph(
    c,
    `query Destination($owner:String!,$name:String!,$slug:String!){
 viewer{id login}
 repository(owner:$owner,name:$name){
 id nameWithOwner isPrivate isArchived hasDiscussionsEnabled
 discussionCategory(slug:$slug){id name slug}
 discussions(first:1){totalCount} watchers(first:1){totalCount} stargazerCount
 }
 }`,
    { owner, name, slug: c.category },
    signal,
  );
  const viewer = record(data.viewer),
    repo = record(data.repository),
    cat = record(repo.discussionCategory);
  if (
    !nodeId(viewer.id) ||
    !string(viewer.login) ||
    !nodeId(repo.id) ||
    !nodeId(cat.id) ||
    cat.slug !== c.category ||
    string(repo.nameWithOwner)?.toLowerCase() !== c.repository.toLowerCase() ||
    repo.isPrivate !== false ||
    repo.isArchived !== false ||
    repo.hasDiscussionsEnabled !== true ||
    (c.actorId && viewer.id !== c.actorId) ||
    (c.repositoryId && repo.id !== c.repositoryId) ||
    (c.categoryId && cat.id !== c.categoryId)
  )
    throw new GitHubError(404);
  return {
    repositoryId: repo.id,
    categoryId: cat.id,
    actorId: viewer.id,
    username: String(viewer.login),
    categoryName: string(cat.name) ?? c.category,
    repo,
  };
}
export async function verifyGitHubConnection(c: GitHubCredentials) {
  const { repositoryId, categoryId, actorId, username, categoryName } = await destination(c);
  return {
    id: `${repositoryId}:${categoryId}:${actorId}`,
    username,
    displayName: `${c.repository} · ${categoryName} (@${username})`,
    metadata: { repository: c.repository, category: c.category, actorId, repositoryId, categoryId },
  };
}
export const scopeFields = "id locked closed viewerDidAuthor repository{id nameWithOwner isPrivate} category{id slug}";
export function checkScope(c: GitHubCredentials, id: string, discussion: JsonRecord) {
  const repo = record(discussion.repository),
    cat = record(discussion.category);
  if (
    discussion.id !== id ||
    discussion.viewerDidAuthor !== true ||
    repo.isPrivate !== false ||
    string(repo.nameWithOwner)?.toLowerCase() !== c.repository.toLowerCase() ||
    cat.slug !== c.category ||
    (c.repositoryId && repo.id !== c.repositoryId) ||
    (c.categoryId && cat.id !== c.categoryId)
  )
    throw new GitHubError(404);
}
