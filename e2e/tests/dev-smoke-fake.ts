import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { localSlot } from "../src/dev-smoke/runner.js";
import { json, serve } from "./helpers.js";

// An in-memory SimplePost used by the DEV smoke self-tests. MCP tools, REST
// routes and two tiny web pages share one store, so parity holds by design and
// any fault is one the test injected.

export const FAKE_TOKEN = "fake-dev-smoke-mcp-token";
export const FAKE_COOKIE = { name: "sp_session", value: "fake-dev-smoke-session" };

type Post = {
  id: string;
  message: string;
  accountIds: string[];
  status: string;
  scheduledFor: string | null;
  updatedAt: string;
};
export type FakeOptions = {
  bigBang?: boolean;
  /** "now" makes the fake web composer submit postingMode "now" (must be blocked). */
  uiMode?: "draft" | "now";
  /** Report a wrong time from get_schedule. */
  scheduleSkewMinutes?: number;
  /** Persist create_post but then fail the call, like a timeout after commit. */
  failCreateAfterSave?: boolean;
  /** MCP discard fails (cleanup must fall back to REST DELETE). */
  failDiscard?: boolean;
  /** Persist create_post_category but then fail the call. */
  failCategoryAfterSave?: boolean;
  /** The web session belongs to another user, who sees none of the MCP accounts. */
  webUserDiffers?: boolean;
};

export class FakeStore {
  posts = new Map<string, Post>();
  categories = new Map<string, { id: string; name: string; color: string }>();
  published = 0;
  calls: Array<{ via: "mcp" | "rest"; name: string; args: Record<string, unknown> }> = [];
  private next = 1;
  readonly accounts = [
    { accountId: "acc-yt", platform: "youtube", username: "yt", displayName: "YT" },
    { accountId: "acc-ig", platform: "instagram", username: "ig", displayName: "IG" },
    { accountId: "acc-x", platform: "x", username: "x", displayName: "X" },
  ];
  constructor(readonly options: FakeOptions = {}) {}

  private create(args: Record<string, unknown>): Post {
    const mode = args.postingMode;
    if (mode === "now" || mode === undefined) this.published++;
    const post: Post = {
      id: `post-${this.next++}`,
      message: String(args.message),
      accountIds: args.accountIds as string[],
      status: mode === "draft" ? "draft" : mode === "schedule" ? "scheduled" : "published",
      scheduledFor: mode === "schedule" ? new Date(String(args.scheduledFor)).toISOString() : null,
      updatedAt: new Date().toISOString(),
    };
    this.posts.set(post.id, post);
    return post;
  }
  private find(id: unknown) {
    const post = this.posts.get(String(id));
    if (!post) throw new Error("Couldn't find that post — it may have been deleted.");
    return post;
  }

  mcp(name: string, args: Record<string, unknown>): Record<string, unknown> {
    this.calls.push({ via: "mcp", name, args });
    switch (name) {
      case "list_accounts":
        return { kind: "accounts", accounts: this.accounts };
      case "create_post": {
        const post = this.create(args);
        if (this.options.failCreateAfterSave) throw new Error("Request timed out");
        return { kind: "post", post };
      }
      case "inspect_posts": {
        if (args.postId) return { kind: "posts", status: "single", posts: [this.find(args.postId)], pagination: null };
        const status = args.status === "drafts" ? "draft" : args.status;
        const posts = [...this.posts.values()].filter((p) => args.status === "all" || p.status === status);
        return { kind: "posts", status: args.status, posts, pagination: { hasNextPage: false } };
      }
      case "get_schedule": {
        const timeZone = String(args.timeZone ?? "UTC");
        const skew = (this.options.scheduleSkewMinutes ?? 0) * 60_000;
        const entries = [...this.posts.values()]
          .filter((p) => p.scheduledFor && localSlot(p.scheduledFor, timeZone).date === args.date)
          .map((p) => {
            const at = new Date(Date.parse(p.scheduledFor!) + skew).toISOString();
            return {
              kind: "post",
              postId: p.id,
              at,
              localTime: localSlot(at, timeZone).time,
              platforms: p.accountIds.map((id) => this.accounts.find((a) => a.accountId === id)!.platform),
            };
          });
        return { kind: "schedule", timeZone, days: [{ date: args.date, entries }] };
      }
      case "update_scheduled_post": {
        const post = this.find(args.postId);
        if (typeof args.message === "string") post.message = args.message;
        post.updatedAt = new Date().toISOString();
        return { kind: "scheduled_post_update", post };
      }
      case "discard_scheduled_post": {
        if (this.options.failDiscard) throw new Error("Service temporarily unavailable");
        const post = this.find(args.postId);
        this.posts.delete(post.id);
        return { post };
      }
      case "list_post_categories":
        return { categories: [...this.categories.values()] };
      case "create_post_category": {
        const category = { id: `cat-${this.next++}`, name: String(args.name), color: "slate" };
        this.categories.set(category.id, category);
        if (this.options.failCategoryAfterSave) throw new Error("Request timed out");
        return { category };
      }
      case "delete_post_category": {
        const category = this.categories.get(String(args.categoryId));
        if (!category) throw new Error("Category not found");
        this.categories.delete(category.id);
        return { deleted: true, category };
      }
      default:
        throw new Error(`fake does not implement ${name}`);
    }
  }

  /** Mirrors SchedulerApi errors: "... failed (404): ..." */
  rest(method: string, route: string, body?: unknown): { status: number; body: unknown } {
    const args = (body ?? {}) as Record<string, unknown>;
    this.calls.push({ via: "rest", name: `${method} ${route}`, args });
    const path = route.split("?")[0];
    const postMatch = /^\/api\/v1\/posts\/([^/]+)$/.exec(path);
    const categoryMatch = /^\/api\/v1\/categories\/([^/]+)$/.exec(path);
    if (method === "GET" && path === "/api/v1/accounts")
      return {
        status: 200,
        body: { accounts: this.accounts.filter((a) => !this.options.webUserDiffers).map((a) => ({ id: a.accountId })) },
      };
    if (method === "GET" && path === "/api/v1/features")
      return { status: 200, body: { features: this.options.bigBang ? ["BIGBANG"] : [] } };
    if (method === "POST" && path === "/api/v1/posts") return { status: 201, body: { post: this.create(args) } };
    if (postMatch) {
      const post = this.posts.get(decodeURIComponent(postMatch[1]));
      if (!post) return { status: 404, body: { error: "Post not found" } };
      if (method === "GET") return { status: 200, body: { post } };
      if (method === "DELETE") {
        this.posts.delete(post.id);
        return { status: 200, body: { success: true } };
      }
      if (method === "PATCH") {
        if (args.postingMode === "now") this.published++;
        post.message = String(args.message);
        post.status = args.postingMode === "draft" ? "draft" : post.status;
        post.updatedAt = new Date().toISOString();
        return { status: 200, body: { post } };
      }
    }
    if (method === "GET" && path === "/api/v1/categories") {
      if (!this.options.bigBang) return { status: 403, body: { error: "Advanced scheduling is not enabled" } };
      return { status: 200, body: { categories: [...this.categories.values()] } };
    }
    if (method === "DELETE" && categoryMatch) {
      if (!this.categories.delete(decodeURIComponent(categoryMatch[1]))) return { status: 404, body: {} };
      return { status: 200, body: { success: true } };
    }
    return { status: 405, body: { error: `fake does not implement ${method} ${path}` } };
  }

  toolNames() {
    return [
      "list_accounts",
      "create_post",
      "validate_post",
      "inspect_posts",
      "upload_media",
      "update_scheduled_post",
      "discard_scheduled_post",
      "get_schedule",
      ...(this.options.bigBang ? ["list_post_categories", "create_post_category", "delete_post_category"] : []),
    ];
  }

  draftsPage() {
    const cards = [...this.posts.values()]
      .filter((p) => p.status === "draft")
      .map((p) => `<a href="/posts/${p.id}"><article><p>${escapeHtml(p.message)}</p></article></a>`)
      .join("");
    return `<!doctype html><html><body><main>${cards}</main></body></html>`;
  }

  editPage(id: string) {
    const post = this.posts.get(id);
    if (!post) return undefined;
    const forced = this.options.uiMode === "now" ? '"now"' : "null";
    return `<!doctype html><html><body><form id="f">
<label for="message">Message</label><textarea id="message"></textarea>
<div role="radiogroup"><button type="button" role="radio" id="post-now">Post Now</button>
<button type="button" role="radio" id="post-draft">Save as Draft</button></div>
<button type="submit">Save</button></form>
<script>
const post = ${JSON.stringify(post)};
let mode = post.status;
document.getElementById("message").value = post.message;
document.getElementById("post-draft").onclick = () => { mode = "draft"; };
document.getElementById("f").onsubmit = async (event) => {
  event.preventDefault();
  await fetch("/api/v1/posts/" + post.id, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: document.getElementById("message").value, accountIds: post.accountIds, postingMode: ${forced} ?? mode }),
  }).catch(() => {});
};
</script></body></html>`;
  }
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** Serves the store over the real MCP Streamable HTTP transport, REST and HTML. */
export async function serveFake(store: FakeStore) {
  const requests: string[] = [];
  const host = await serve(async (req, res, body) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    requests.push(`${req.method} ${url.pathname}`);
    if (url.pathname === "/mcp") {
      if (req.headers.authorization !== `Bearer ${FAKE_TOKEN}`) return json(res, { error: "unauthorized" }, 401);
      const server = new McpServer({ name: "fake-simplepost", version: "1.0.0" });
      for (const name of store.toolNames())
        server.registerTool(name, { inputSchema: z.object({}).passthrough() }, async (args) => {
          try {
            const result = store.mcp(name, args as Record<string, unknown>);
            return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
          } catch (error) {
            return { isError: true, content: [{ type: "text" as const, text: (error as Error).message }] };
          }
        });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await server.connect(transport);
      res.on("close", () => void server.close());
      return transport.handleRequest(req, res, body);
    }
    if (!(req.headers.cookie ?? "").includes(`${FAKE_COOKIE.name}=${FAKE_COOKIE.value}`))
      return json(res, { error: "Unauthorized" }, 401);
    if (url.pathname.startsWith("/api/")) {
      const result = store.rest(req.method ?? "GET", url.pathname + url.search, body);
      return json(res, result.body, result.status);
    }
    const html =
      url.pathname === "/"
        ? store.draftsPage()
        : /^\/posts\/([^/]+)\/edit$/.test(url.pathname)
          ? store.editPage(decodeURIComponent(url.pathname.split("/")[2]))
          : undefined;
    res.writeHead(html ? 200 : 404, { "content-type": "text/html" });
    res.end(html ?? "not found");
  });
  return { ...host, requests };
}

export function fakeStorageState(domain = "127.0.0.1") {
  return {
    cookies: [
      {
        ...FAKE_COOKIE,
        domain,
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: false,
        sameSite: "Lax" as const,
      },
    ],
    origins: [],
  };
}
