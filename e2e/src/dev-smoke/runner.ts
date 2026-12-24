import {
  DEFAULT_SCHEDULE_DAYS,
  guardMcpCall,
  guardRestRequest,
  smokeScheduleTime,
  SmokeSafetyError,
  type Owned,
} from "./guards.js";

// Transport-neutral core of the DEV smoke suite. The live script wires real
// MCP, REST and browser adapters; offline self-tests wire fakes.

export type SmokeMcp = {
  call<T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T>;
  toolNames(): Promise<string[]>;
};
export type SmokeRest = {
  request<T = Record<string, unknown>>(route: string, init?: { method?: string; body?: unknown }): Promise<T>;
};
export type SmokeUi = {
  /** The web drafts list shows the post with this text. */
  assertDraftListed(postId: string, text: string): Promise<void>;
  /** Edit the draft's message in the web composer and save it as a draft. */
  editDraftMessage(postId: string, from: string, to: string): Promise<void>;
};
export type SmokeDeps = {
  mcp: SmokeMcp;
  rest: SmokeRest;
  ui: SmokeUi;
  runId: string;
  timeZone: string;
  scheduleDays?: number;
  accountIds?: string[];
  now?: () => number;
  log?: (line: string) => void;
  redact?: (text: string) => string;
};
export type CaseStatus = "pass" | "fail" | "skip";
export type CaseResult = { id: string; title: string; status: CaseStatus; detail: string; ms: number };
export type SmokeReport = {
  runId: string;
  results: CaseResult[];
  ok: boolean;
  owned: { posts: string[]; categories: string[] };
};

type McpAccount = { accountId: string; platform: string; credentialStatus?: { action?: string } };
type PostLike = {
  id: string;
  message: string;
  status: string;
  scheduledFor?: string | null;
  accountIds?: string[];
};
type ScheduleResult = {
  timeZone: string;
  days: Array<{
    date: string;
    entries: Array<{ kind: string; postId: string | null; at: string; localTime: string; platforms: string[] }>;
  }>;
};

export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{1,24}$/;
/** Platforms that accept a text-only post, most reliable first (no expiring refresh tokens). */
const TEXT_PLATFORMS = ["telegram", "bluesky", "x", "threads", "linkedin", "facebook"];

export const runTag = (runId: string) => `[dev-smoke ${runId}]`;

class Skip {
  constructor(readonly reason: string) {}
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function sameInstant(actual: unknown, expected: string, what: string) {
  check(
    typeof actual === "string" && Date.parse(actual) === Date.parse(expected),
    `${what}: expected ${expected}, got ${JSON.stringify(actual)}`,
  );
}
function sameSet(actual: readonly string[] | undefined, expected: readonly string[], what: string) {
  const a = [...new Set(actual ?? [])].sort();
  const b = [...new Set(expected)].sort();
  check(
    a.length === b.length && a.every((v, i) => v === b[i]),
    `${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`,
  );
}
const normalizeSpaces = (value: string) => value.replace(/[\s  ]+/g, " ").trim();

/** Calendar date (YYYY-MM-DD) and get_schedule's en-US time label for an instant in a timezone. */
export function localSlot(iso: string, timeZone: string) {
  const instant = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(instant),
  };
}

/** Explicit IDs win; otherwise the first non-YouTube account, preferring text-only platforms. */
export function selectAccounts(accounts: McpAccount[], requested?: string[]): McpAccount[] {
  if (requested?.length) {
    const chosen = requested.map((id) => accounts.find((a) => a.accountId === id));
    const missing = requested.filter((_, i) => !chosen[i]);
    if (missing.length) throw new Error(`E2E_DEV_ACCOUNT_IDS not connected for this user: ${missing.join(", ")}`);
    return chosen as McpAccount[];
  }
  const usable = accounts.filter((a) => a.platform !== "youtube" && a.credentialStatus?.action !== "reconnect");
  for (const platform of TEXT_PLATFORMS) {
    const match = usable.find((a) => a.platform === platform);
    if (match) return [match];
  }
  if (usable[0]) return [usable[0]];
  throw new Error(
    "No usable non-YouTube account is connected for the DEV smoke user; connect a Telegram or Bluesky one.",
  );
}

function isGone(error: unknown) {
  return /\(404\)|not found|couldn't find|could not find|may have been deleted/i.test(
    error instanceof Error ? error.message : String(error),
  );
}
async function expectGone(read: () => Promise<unknown>, what: string) {
  try {
    await read();
  } catch (error) {
    if (isGone(error)) return;
    throw new Error(`${what}: could not confirm deletion: ${(error as Error).message ?? error}`);
  }
  throw new Error(`${what} still exists after cleanup`);
}

type CleanupTask = { label: string; steps: Array<() => Promise<unknown>> };

export async function runDevSmoke(deps: SmokeDeps): Promise<SmokeReport> {
  if (!RUN_ID_PATTERN.test(deps.runId)) throw new SmokeSafetyError(`Invalid run ID ${JSON.stringify(deps.runId)}`);
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const redact = deps.redact ?? ((text: string) => text);
  const tag = runTag(deps.runId);
  const posts = new Set<string>();
  const categories = new Set<string>();
  const owned: Owned = { posts, categories };
  const cleanup: CleanupTask[] = [];
  const results: CaseResult[] = [];

  const mcp = <T>(name: string, args: Record<string, unknown>) => {
    guardMcpCall(name, args, now(), owned);
    return deps.mcp.call<T>(name, args);
  };
  const rest = <T>(route: string, init: { method?: string; body?: unknown } = {}) => {
    guardRestRequest(init.method ?? "GET", route, init.body, now(), owned);
    return deps.rest.request<T>(route, init);
  };
  const inspectOne = async (postId: string) => {
    const result = await mcp<{ posts: PostLike[] }>("inspect_posts", { postId });
    check(result.posts?.[0]?.id === postId, `inspect_posts did not return post ${postId}`);
    return result.posts[0];
  };
  const restPost = async (postId: string) =>
    (await rest<{ post: PostLike }>(`/api/v1/posts/${encodeURIComponent(postId)}`)).post;
  const discardPost = (postId: string) => mcp("discard_scheduled_post", { postId });
  const deletePost = (postId: string) => rest(`/api/v1/posts/${encodeURIComponent(postId)}`, { method: "DELETE" });
  const ownPost = (postId: string, primary: "mcp" | "rest") => {
    posts.add(postId);
    cleanup.push({
      label: `post ${postId}`,
      steps:
        primary === "mcp"
          ? [() => discardPost(postId), () => deletePost(postId)]
          : [() => deletePost(postId), () => discardPost(postId)],
    });
  };

  const run = async (id: string, title: string, body: () => Promise<string | Skip>) => {
    const started = now();
    log(`[${id}] ${title}`);
    let result: CaseResult;
    try {
      const outcome = await body();
      result =
        outcome instanceof Skip
          ? { id, title, status: "skip", detail: outcome.reason, ms: 0 }
          : { id, title, status: "pass", detail: outcome, ms: 0 };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { id, title, status: "fail", detail: redact(message.split("\nCall log:")[0]).slice(0, 600), ms: 0 };
    }
    result.ms = Math.max(0, now() - started);
    log(`[${id}] ${result.status.toUpperCase()} ${result.detail}`);
    results.push(result);
    return result;
  };

  let accounts: McpAccount[] = [];
  let platforms: string[] = [];
  let accountIds: string[] = [];
  let scheduled: { id: string; at: string } | undefined;
  let bigBang = false;
  try {
    const setup = await run("setup", "Credentials valid, same user on MCP and web, accounts chosen", async () => {
      try {
        accounts = (await mcp<{ accounts: McpAccount[] }>("list_accounts", {})).accounts ?? [];
      } catch (error) {
        if (/\b401\b|unauthori[sz]ed|invalid_token/i.test((error as Error).message))
          throw new Error(
            `MCP token rejected; refresh E2E_DEV_MCP_TOKEN (tokens last 90 days). ${(error as Error).message}`,
          );
        throw error;
      }
      let web: Array<{ id: string }>;
      try {
        web = (await rest<{ accounts?: Array<{ id: string }> }>("/api/v1/accounts")).accounts ?? [];
      } catch (error) {
        if (/\((401|403)\)/.test((error as Error).message))
          throw new Error(`Web session rejected; refresh E2E_DEV_STORAGE_STATE. ${(error as Error).message}`);
        throw error;
      }
      const chosen = selectAccounts(accounts, deps.accountIds);
      accountIds = chosen.map((a) => a.accountId);
      platforms = [...new Set(chosen.map((a) => a.platform))];
      const foreign = accountIds.filter((id) => !web.some((a) => a.id === id));
      check(
        !foreign.length,
        `The MCP token and web session belong to different users (web cannot see ${foreign.join(", ")}).`,
      );
      return `${chosen.map((a) => `${a.platform}:${a.accountId}`).join(", ")}; tag ${tag}`;
    });
    if (setup.status !== "fail") await runCases();
  } finally {
    // Always runs, including after a failed or thrown case.
    await runCleanup();
  }
  return report();

  async function runCases() {
    await run("a", "MCP draft -> web drafts list -> web edit -> MCP inspect_posts", async () => {
      const text = `${tag} case a: draft created through MCP`;
      const created = await mcp<{ post: PostLike }>("create_post", {
        message: text,
        accountIds,
        postingMode: "draft",
        idempotencyKey: `dev-smoke-${deps.runId}-a`,
      });
      const id = created.post?.id;
      check(id, "create_post returned no post ID");
      ownPost(id, "mcp");
      check(created.post.status === "draft", `create_post saved status ${created.post.status}, expected draft`);
      await deps.ui.assertDraftListed(id, text);
      const edited = `${tag} case a: edited in the web composer`;
      await deps.ui.editDraftMessage(id, text, edited);
      const seen = await inspectOne(id);
      check(seen.message === edited, `inspect_posts message ${JSON.stringify(seen.message)} != web edit`);
      check(seen.status === "draft", `inspect_posts status ${seen.status}, expected draft`);
      return `draft ${id}: listed and edited on the web, MCP returned the edit`;
    });

    await run("b", "Web REST schedule (>=60 days) -> MCP inspect_posts + get_schedule", async () => {
      const at = smokeScheduleTime(now(), deps.scheduleDays ?? DEFAULT_SCHEDULE_DAYS);
      const text = `${tag} case b: scheduled through web REST`;
      const created = await rest<{ post: PostLike }>("/api/v1/posts", {
        method: "POST",
        body: {
          message: text,
          accountIds,
          postingMode: "schedule",
          scheduledFor: at,
          idempotencyKey: `dev-smoke-${deps.runId}-b`,
        },
      });
      const id = created.post?.id;
      check(id, "POST /api/v1/posts returned no post ID");
      ownPost(id, "rest");
      scheduled = { id, at };
      check(created.post.status === "scheduled", `REST saved status ${created.post.status}, expected scheduled`);
      const web = await restPost(id);
      sameInstant(web.scheduledFor, at, "web scheduledFor");
      const seen = await inspectOne(id);
      check(seen.status === "scheduled", `inspect_posts status ${seen.status}, expected scheduled`);
      sameInstant(seen.scheduledFor, at, "inspect_posts scheduledFor");
      sameSet(seen.accountIds, accountIds, "inspect_posts accountIds");
      check(seen.message === text, "inspect_posts message differs from the web-created text");
      const slot = localSlot(at, deps.timeZone);
      const schedule = await mcp<ScheduleResult>("get_schedule", {
        view: "day",
        date: slot.date,
        timeZone: deps.timeZone,
      });
      check(
        schedule.timeZone === deps.timeZone,
        `get_schedule answered in ${schedule.timeZone}, asked ${deps.timeZone}`,
      );
      const entry = schedule.days
        ?.find((day) => day.date === slot.date)
        ?.entries.find((e) => e.kind === "post" && e.postId === id);
      check(entry, `get_schedule ${slot.date} (${deps.timeZone}) does not list post ${id}`);
      sameInstant(entry.at, at, "get_schedule at");
      check(
        normalizeSpaces(entry.localTime) === normalizeSpaces(slot.time),
        `get_schedule localTime ${JSON.stringify(entry.localTime)}, expected ${JSON.stringify(slot.time)}`,
      );
      sameSet(entry.platforms, platforms, "get_schedule platforms");
      return `post ${id} at ${at} = ${slot.date} ${slot.time} ${deps.timeZone} on ${platforms.join(", ")}`;
    });

    await run("c", "MCP update_scheduled_post message -> web GET /api/v1/posts/[id]", async () => {
      if (!scheduled) return new Skip("case b did not create a scheduled post");
      const text = `${tag} case c: message updated through MCP`;
      const updated = await mcp<{ post: PostLike }>("update_scheduled_post", { postId: scheduled.id, message: text });
      check(updated.post?.message === text, "update_scheduled_post did not echo the new message");
      const web = await restPost(scheduled.id);
      check(web.message === text, `web message ${JSON.stringify(web.message)} != MCP update`);
      check(web.status === "scheduled", `web status ${web.status}, expected scheduled`);
      sameInstant(web.scheduledFor, scheduled.at, "web scheduledFor after MCP update");
      return `post ${scheduled.id}: web returned the MCP message, time unchanged`;
    });

    await run("d", "MCP create_post_category -> web GET /api/v1/categories (BIGBANG)", async () => {
      const [features, tools] = await Promise.all([
        rest<{ features?: string[] }>("/api/v1/features"),
        deps.mcp.toolNames(),
      ]);
      const web = features.features?.includes("BIGBANG") ?? false;
      const viaMcp = tools.includes("create_post_category") && tools.includes("list_post_categories");
      if (!web && !viaMcp) return new Skip("BIGBANG is not enabled for the DEV smoke user");
      check(web === viaMcp, `BIGBANG mismatch: web features=${web}, MCP category tools=${viaMcp}`);
      bigBang = true;
      const name = `dev-smoke ${deps.runId}`;
      const created = await mcp<{ category: { id: string; name: string } }>("create_post_category", { name });
      const id = created.category?.id;
      check(id, "create_post_category returned no category ID");
      categories.add(id);
      cleanup.push({
        label: `category ${id}`,
        steps: [
          () => mcp("delete_post_category", { categoryId: id }),
          () => rest(`/api/v1/categories/${encodeURIComponent(id)}`, { method: "DELETE" }),
        ],
      });
      const listed = (await rest<{ categories: Array<{ id: string; name: string }> }>("/api/v1/categories")).categories;
      const match = listed?.find((c) => c.id === id);
      check(match, `web categories do not list ${id}`);
      check(match.name === name, `web category name ${JSON.stringify(match.name)} != ${JSON.stringify(name)}`);
      return `category ${id} "${name}" visible on the web`;
    });
  }

  async function runCleanup() {
    await run("e", "Cleanup: discard/delete everything this run created, then verify", async () => {
      const problems: string[] = [];
      for (const task of [...cleanup].reverse()) {
        const errors: string[] = [];
        let done = false;
        // Primary route first, then the other interface; "not found" also means it is gone.
        for (const step of task.steps) {
          try {
            await step();
            done = true;
          } catch (error) {
            done = isGone(error);
            if (!done) errors.push((error as Error).message);
          }
          if (done) break;
        }
        if (!done) problems.push(`${task.label}: ${errors.join(" | ")}`);
      }
      // A create that timed out may still have saved a post; find it by this run's tag.
      let swept = 0;
      if (accountIds.length) {
        try {
          for (const status of ["drafts", "scheduled"] as const)
            for (let page = 1; page <= 5; page++) {
              const listing = await mcp<{ posts: PostLike[]; pagination?: { hasNextPage?: boolean } | null }>(
                "inspect_posts",
                { status, page, limit: 50 },
              );
              for (const post of listing.posts ?? [])
                if (post.message?.includes(tag) && !posts.has(post.id)) {
                  posts.add(post.id);
                  swept++;
                  await discardPost(post.id)
                    .catch(() => deletePost(post.id))
                    .catch((error) => problems.push(`sweep ${post.id}: ${error.message}`));
                }
              if (!listing.pagination?.hasNextPage) break;
            }
        } catch (error) {
          problems.push(`sweep: ${(error as Error).message}`);
        }
      }
      for (const id of posts) {
        await expectGone(() => restPost(id), `web post ${id}`).catch((e) => problems.push(e.message));
        await expectGone(() => inspectOne(id), `MCP post ${id}`).catch((e) => problems.push(e.message));
      }
      if (bigBang) {
        try {
          const name = `dev-smoke ${deps.runId}`;
          const { categories: all } = await mcp<{ categories: Array<{ id: string; name: string }> }>(
            "list_post_categories",
            {},
          );
          for (const category of all ?? [])
            if (category.name === name && !categories.has(category.id)) {
              categories.add(category.id);
              swept++;
              await mcp("delete_post_category", { categoryId: category.id }).catch((error) =>
                problems.push(`sweep category ${category.id}: ${error.message}`),
              );
            }
        } catch (error) {
          problems.push(`category sweep: ${(error as Error).message}`);
        }
      }
      if (bigBang && categories.size) {
        try {
          const listed = (await rest<{ categories: Array<{ id: string }> }>("/api/v1/categories")).categories ?? [];
          for (const id of categories)
            if (listed.some((c) => c.id === id)) problems.push(`category ${id} still listed after cleanup`);
        } catch (error) {
          problems.push(`category verification: ${(error as Error).message}`);
        }
      }
      check(!problems.length, problems.join("; "));
      return `removed ${posts.size} post(s)${swept ? ` (${swept} found by tag)` : ""} and ${categories.size} category(ies); verified on web and MCP`;
    });
  }

  function report(): SmokeReport {
    return {
      runId: deps.runId,
      results,
      ok: results.every((r) => r.status !== "fail"),
      owned: { posts: [...posts], categories: [...categories] },
    };
  }
}

export function formatTable(results: CaseResult[]): string {
  const rows = results.map((r) => [
    r.id,
    r.status.toUpperCase(),
    `${(r.ms / 1000).toFixed(1)}s`,
    r.title,
    r.detail.replace(/\s+/g, " "),
  ]);
  const head = ["Case", "Result", "Time", "Check", "Detail"];
  const widths = head.map((h, i) => Math.min(i === 4 ? 200 : 70, Math.max(h.length, ...rows.map((r) => r[i].length))));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => c.slice(0, widths[i]).padEnd(widths[i]))
      .join("  ")
      .trimEnd();
  return [line(head), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

export function markdownSummary(report: SmokeReport, origin: string): string {
  const escape = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ");
  return [
    `### DEV smoke ${report.ok ? "passed" : "FAILED"} (${report.runId})`,
    "",
    `Target: ${origin}`,
    "",
    "| Case | Result | Check | Detail |",
    "| --- | --- | --- | --- |",
    ...report.results.map((r) => `| ${r.id} | ${r.status.toUpperCase()} | ${escape(r.title)} | ${escape(r.detail)} |`),
    "",
  ].join("\n");
}
