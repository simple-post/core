import { test, expect } from "@playwright/test";
import { existsSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  assertDevTarget,
  guardMcpCall,
  guardRestRequest,
  MIN_SCHEDULE_DAYS,
  smokeScheduleTime,
  SmokeSafetyError,
  type Owned,
} from "../src/dev-smoke/guards.js";
import { readDevSmokeEnv, runDevSmokeLive, MCP_TOKEN_ENV } from "../src/dev-smoke/live.js";
import { formatTable, runDevSmoke, runTag, selectAccounts, type SmokeDeps } from "../src/dev-smoke/runner.js";
import {
  assertStateForHost,
  decodeStorageState,
  materializeStorageState,
  withSessionCookies,
} from "../src/dev-smoke/storage-state.js";
import { FAKE_TOKEN, FakeStore, fakeStorageState, serveFake, type FakeOptions } from "./dev-smoke-fake.js";

const NOW = Date.parse("2026-12-21T10:00:00.000Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();
const none: Owned = { posts: new Set(), categories: new Set() };
const owned: Owned = { posts: new Set(["mine"]), categories: new Set(["my-cat"]) };
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");

test.describe("DEV smoke host guard", () => {
  for (const url of [
    "https://app.simplepost.social",
    "https://APP.SimplePost.social/",
    "https://app.simplepost.social.",
    "http://app.simplepost.social",
    "https://app.simplepost.social/schedule",
    "https://simplepost.social",
    "https://www.simplepost.social",
  ])
    test(`refuses production ${url}`, () => {
      expect(() => assertDevTarget(url)).toThrow(/production/);
    });

  for (const url of [
    "https://example.com",
    "https://dev.simplepost.social.example.com",
    "https://staging.simplepost.social",
    "https://10.0.0.5",
  ])
    test(`refuses unknown host ${url}`, () => {
      expect(() => assertDevTarget(url)).toThrow(/unknown host/);
    });

  test("refuses insecure, credentialed or path URLs on DEV", () => {
    expect(() => assertDevTarget("http://dev.simplepost.social")).toThrow(/HTTPS/);
    expect(() => assertDevTarget("https://user:pw@dev.simplepost.social")).toThrow(/origin/);
    expect(() => assertDevTarget("https://dev.simplepost.social/mcp")).toThrow(/origin/);
    expect(() => assertDevTarget("not a url")).toThrow(/valid URL/);
  });

  test("accepts the DEV allowlist and loopback", () => {
    expect(assertDevTarget("https://dev.simplepost.social/")).toBe("https://dev.simplepost.social");
    expect(assertDevTarget("http://localhost:3000")).toBe("http://localhost:3000");
    expect(assertDevTarget("http://127.0.0.1:4100")).toBe("http://127.0.0.1:4100");
  });

  test("environment parsing refuses production before reading credentials", () => {
    expect(() => readDevSmokeEnv({ E2E_DEV_BASE_URL: "https://app.simplepost.social" })).toThrow(/production/);
    expect(() => readDevSmokeEnv({ E2E_DEV_BASE_URL: "https://evil.example" })).toThrow(/unknown host/);
  });

  test("the live runner re-checks the host before any I/O", async () => {
    const cfg = readDevSmokeEnv(
      { E2E_DEV_MCP_TOKEN: "t", E2E_DEV_STORAGE_STATE: b64(fakeStorageState("dev.simplepost.social")) },
      "/tmp",
    );
    expect(cfg.origin).toBe("https://dev.simplepost.social");
    await expect(runDevSmokeLive({ ...cfg, origin: "https://app.simplepost.social" }, () => {})).rejects.toThrow(
      SmokeSafetyError,
    );
  });
});

test.describe("DEV smoke publish guard", () => {
  test("schedule times are at least 60 days out", () => {
    expect(() => smokeScheduleTime(NOW, MIN_SCHEDULE_DAYS - 1)).toThrow(/at least 60 days/);
    expect(Date.parse(smokeScheduleTime(NOW, 60)) - NOW).toBeGreaterThanOrEqual(60 * DAY);
    expect(Date.parse(smokeScheduleTime(NOW)) - NOW).toBeGreaterThanOrEqual(75 * DAY);
    expect(() =>
      readDevSmokeEnv({
        E2E_DEV_MCP_TOKEN: "t",
        E2E_DEV_STORAGE_STATE: b64(fakeStorageState("dev.simplepost.social")),
        E2E_DEV_SCHEDULE_DAYS: "30",
      }),
    ).toThrow(/at least 60/);
  });

  test("MCP writes must be drafts or far-future schedules", () => {
    const create = (args: Record<string, unknown>) => () => guardMcpCall("create_post", args, NOW, none);
    expect(create({ postingMode: "draft" })).not.toThrow();
    expect(create({ postingMode: "schedule", scheduledFor: at(60) })).not.toThrow();
    expect(create({ postingMode: "schedule", scheduledFor: at(59.9) })).toThrow(/less than 60 days/);
    expect(create({ postingMode: "schedule" })).toThrow(/ISO datetime/);
    expect(create({})).toThrow(/explicit/);
    expect(create({ postingMode: "now" })).toThrow(/refused/);
    expect(create({ postingMode: "next_slot" })).toThrow(/refused/);
    expect(create({ postingMode: "draft", accountSchedules: [] })).toThrow(/accountSchedules/);
    const update = (args: Record<string, unknown>) => () => guardMcpCall("update_scheduled_post", args, NOW, owned);
    expect(update({ postId: "mine", message: "x" })).not.toThrow();
    expect(update({ postId: "mine", scheduledFor: at(10) })).toThrow(/less than 60 days/);
    expect(update({ postId: "mine", postingMode: "schedule", scheduledFor: at(1) })).toThrow(/less than 60 days/);
    expect(update({ postId: "someone-else", message: "x" })).toThrow(/not created by this run/);
    expect(() => guardMcpCall("discard_scheduled_post", { postId: "other" }, NOW, owned)).toThrow(/not created/);
    expect(() => guardMcpCall("delete_post_category", { categoryId: "other" }, NOW, owned)).toThrow(/not created/);
    for (const tool of ["reply_to_post", "commit_post_editor_session", "update_posting_slots", "upload_media"])
      expect(() => guardMcpCall(tool, {}, NOW, owned)).toThrow(/not allowed/);
  });

  test("REST writes are limited to safe creates and owned posts", () => {
    expect(() => guardRestRequest("GET", "/api/v1/posts/anything", undefined, NOW, none)).not.toThrow();
    expect(() =>
      guardRestRequest("POST", "/api/v1/posts", { postingMode: "schedule", scheduledFor: at(61) }, NOW, none),
    ).not.toThrow();
    expect(() =>
      guardRestRequest("POST", "/api/v1/posts", { postingMode: "schedule", scheduledFor: at(30) }, NOW, none),
    ).toThrow(/less than 60 days/);
    expect(() => guardRestRequest("POST", "/api/v1/posts", { message: "defaults to schedule" }, NOW, none)).toThrow(
      /explicit/,
    );
    expect(() => guardRestRequest("PATCH", "/api/v1/posts/mine", { postingMode: "now" }, NOW, owned)).toThrow(
      /refused/,
    );
    expect(() => guardRestRequest("PATCH", "/api/v1/posts/mine", { postingMode: "draft" }, NOW, owned)).not.toThrow();
    expect(() => guardRestRequest("DELETE", "/api/v1/posts/other", undefined, NOW, owned)).toThrow(/not created/);
    expect(() => guardRestRequest("POST", "/api/v1/posts/mine/retry", {}, NOW, owned)).toThrow(/not allowed/);
    expect(() => guardRestRequest("POST", "/api/v1/categories", {}, NOW, owned)).toThrow(/not allowed/);
  });
});

test.describe("DEV smoke storage state", () => {
  const state = fakeStorageState("dev.simplepost.social");

  test("decodes base64, base64url, inline JSON and file paths", async ({}, testInfo) => {
    expect(decodeStorageState(b64(state))).toEqual(state);
    expect(decodeStorageState(Buffer.from(JSON.stringify(state)).toString("base64url"))).toEqual(state);
    expect(decodeStorageState(`${b64(state).slice(0, 20)}\n${b64(state).slice(20)}`)).toEqual(state);
    expect(decodeStorageState(JSON.stringify(state))).toEqual(state);
    const file = testInfo.outputPath("state.json");
    await writeFile(file, JSON.stringify(state));
    expect(decodeStorageState(file)).toEqual(state);
    expect(decodeStorageState(b64({ cookies: state.cookies }))).toEqual({ cookies: state.cookies, origins: [] });
  });

  test("rejects missing, malformed or wrong-host sessions", () => {
    expect(() => decodeStorageState(undefined)).toThrow(/Set E2E_DEV_STORAGE_STATE/);
    expect(() => decodeStorageState("/no/such/file.json")).toThrow(/neither an existing file nor base64/);
    expect(() => decodeStorageState(b64("just a string"))).toThrow(/missing cookies/);
    expect(() => decodeStorageState(Buffer.from("{not json").toString("base64"))).toThrow(/not valid JSON/);
    expect(() => decodeStorageState(b64({ cookies: [{ name: "a" }] }))).toThrow(/malformed cookie/);
    expect(() => assertStateForHost(fakeStorageState("app.simplepost.social"), "dev.simplepost.social")).toThrow(
      /no cookies for dev.simplepost.social/,
    );
    expect(() => assertStateForHost(fakeStorageState(".dev.simplepost.social"), "dev.simplepost.social")).not.toThrow();
    expect(() =>
      readDevSmokeEnv({
        E2E_DEV_MCP_TOKEN: "t",
        E2E_DEV_STORAGE_STATE: b64(fakeStorageState("app.simplepost.social")),
      }),
    ).toThrow(/no cookies for dev.simplepost.social/);
  });

  test("loads exported cookies as session cookies so the server decides expiry", () => {
    const expired = { cookies: [{ ...state.cookies[0], expires: 1 }], origins: [] };
    expect(withSessionCookies(expired).cookies[0].expires).toBe(-1);
    expect(expired.cookies[0].expires).toBe(1);
  });

  test("materializes a private temp file and removes it", async () => {
    const file = await materializeStorageState(state);
    expect(statSync(file.path).mode & 0o777).toBe(0o600);
    expect(decodeStorageState(file.path)).toEqual(state);
    await file.dispose();
    expect(existsSync(file.path)).toBe(false);
  });
});

function memoryDeps(store: FakeStore, overrides: Partial<SmokeDeps> = {}): SmokeDeps {
  return {
    runId: "selftest-1",
    timeZone: "Europe/Berlin",
    now: () => NOW,
    mcp: {
      call: async <T>(name: string, args: Record<string, unknown>) => store.mcp(name, args) as T,
      toolNames: async () => store.toolNames(),
    },
    rest: {
      request: async <T>(route: string, init: { method?: string; body?: unknown } = {}) => {
        const method = init.method ?? "GET";
        const result = store.rest(method, route, init.body);
        if (result.status >= 400) throw new Error(`Scheduler ${method} ${route} failed (${result.status})`);
        return result.body as T;
      },
    },
    ui: {
      assertDraftListed: async (id, text) => {
        if (store.posts.get(id)?.message !== text) throw new Error("draft not listed");
      },
      editDraftMessage: async (id, _from, to) => {
        store.rest("PATCH", `/api/v1/posts/${id}`, { message: to, postingMode: "draft" });
      },
    },
    ...overrides,
  };
}
const statuses = (report: { results: Array<{ id: string; status: string }> }) =>
  Object.fromEntries(report.results.map((r) => [r.id, r.status]));

test.describe("DEV smoke runner (in memory)", () => {
  test("passes every case, removes everything and never publishes", async () => {
    const store = new FakeStore({ bigBang: true });
    const report = await runDevSmoke(memoryDeps(store));
    expect(statuses(report)).toEqual({ setup: "pass", a: "pass", b: "pass", c: "pass", d: "pass", e: "pass" });
    expect(report.ok).toBe(true);
    expect(store.posts.size).toBe(0);
    expect(store.categories.size).toBe(0);
    expect(store.published).toBe(0);
    expect(report.results[0].detail).toContain("x:acc-x");
    expect(store.calls.find((c) => c.name === "get_schedule")?.args).toMatchObject({ timeZone: "Europe/Berlin" });
    const scheduled = store.calls.find((c) => c.name === "POST /api/v1/posts")!.args;
    expect(Date.parse(String(scheduled.scheduledFor)) - NOW).toBeGreaterThanOrEqual(60 * DAY);
    expect(formatTable(report.results)).toMatch(/^Case\s+Result/);
  });

  test("skips categories without BIGBANG", async () => {
    const store = new FakeStore({ bigBang: false });
    const report = await runDevSmoke(memoryDeps(store));
    expect(statuses(report).d).toBe("skip");
    expect(report.ok).toBe(true);
  });

  test("cleanup runs when the web step fails", async () => {
    const store = new FakeStore();
    const deps = memoryDeps(store);
    deps.ui.assertDraftListed = async () => {
      throw new TypeError("page crashed");
    };
    const report = await runDevSmoke(deps);
    expect(statuses(report)).toMatchObject({ a: "fail", b: "pass", c: "pass", e: "pass" });
    expect(report.results.find((r) => r.id === "a")!.detail).toContain("page crashed");
    expect(report.owned.posts).toHaveLength(2);
    expect(store.posts.size).toBe(0);
    expect(report.ok).toBe(false);
  });

  test("cleanup runs when a parity check fails after creation", async () => {
    const store = new FakeStore({ scheduleSkewMinutes: 60 });
    const report = await runDevSmoke(memoryDeps(store));
    expect(statuses(report)).toMatchObject({ b: "fail", c: "pass", e: "pass" });
    expect(report.results.find((r) => r.id === "b")!.detail).toMatch(/get_schedule at/);
    expect(store.posts.size).toBe(0);
  });

  test("cleanup finds a post whose create call failed after saving", async () => {
    const store = new FakeStore({ failCreateAfterSave: true });
    const report = await runDevSmoke(memoryDeps(store));
    expect(statuses(report)).toMatchObject({ a: "fail", e: "pass" });
    expect(report.results.find((r) => r.id === "e")!.detail).toContain("1 found by tag");
    expect(store.posts.size).toBe(0);
  });

  test("cleanup finds a category whose create call failed after saving", async () => {
    const store = new FakeStore({ bigBang: true, failCategoryAfterSave: true });
    const report = await runDevSmoke(memoryDeps(store));
    expect(statuses(report)).toMatchObject({ d: "fail", e: "pass" });
    expect(report.results.find((r) => r.id === "e")!.detail).toContain("1 found by tag");
    expect(store.categories.size).toBe(0);
  });

  test("cleanup falls back to REST DELETE when MCP discard fails", async () => {
    const store = new FakeStore({ failDiscard: true });
    const report = await runDevSmoke(memoryDeps(store));
    expect(statuses(report).e).toBe("pass");
    expect(store.calls.filter((c) => c.name.startsWith("DELETE /api/v1/posts/"))).toHaveLength(2);
    expect(store.posts.size).toBe(0);
  });

  test("cleanup reports posts it could not remove", async () => {
    const store = new FakeStore();
    const deps = memoryDeps(store);
    const rest = deps.rest.request;
    deps.rest.request = async (route, init) => {
      if (init?.method === "DELETE") throw new Error("Scheduler DELETE failed (503)");
      return rest(route, init);
    };
    store.options.failDiscard = true;
    const report = await runDevSmoke(deps);
    expect(statuses(report).e).toBe("fail");
    expect(report.results.find((r) => r.id === "e")!.detail).toMatch(/still exists|503/);
  });

  test("a too-short schedule is refused before any request", async () => {
    const store = new FakeStore();
    const report = await runDevSmoke(memoryDeps(store, { scheduleDays: 59 }));
    expect(statuses(report)).toMatchObject({ b: "fail", c: "skip", e: "pass" });
    expect(store.calls.some((c) => c.name === "POST /api/v1/posts")).toBe(false);
  });

  test("unknown account IDs stop the run before anything is created", async () => {
    const store = new FakeStore();
    const report = await runDevSmoke(memoryDeps(store, { accountIds: ["missing"] }));
    expect(statuses(report)).toEqual({ setup: "fail", e: "pass" });
    expect(store.calls.filter((c) => c.name === "create_post")).toHaveLength(0);
  });

  test("refuses to run when MCP and web credentials belong to different users", async () => {
    const store = new FakeStore({ webUserDiffers: true });
    const report = await runDevSmoke(memoryDeps(store));
    expect(statuses(report)).toEqual({ setup: "fail", e: "pass" });
    expect(report.results[0].detail).toMatch(/different users/);
    expect(store.calls.some((c) => c.name === "create_post")).toBe(false);
  });

  test("explains rejected credentials", async () => {
    const store = new FakeStore();
    const expired = memoryDeps(store);
    expired.rest.request = async (route) => {
      throw new Error(`Scheduler GET ${route} failed (401): Unauthorized`);
    };
    expect((await runDevSmoke(expired)).results[0].detail).toMatch(/refresh E2E_DEV_STORAGE_STATE/);
    const revoked = memoryDeps(store);
    revoked.mcp.call = async () => {
      throw new Error("Error POSTing to endpoint (HTTP 401): invalid_token");
    };
    expect((await runDevSmoke(revoked)).results[0].detail).toMatch(/refresh E2E_DEV_MCP_TOKEN/);
  });

  test("account selection skips YouTube and prefers text platforms", () => {
    const store = new FakeStore();
    expect(selectAccounts(store.accounts).map((a) => a.accountId)).toEqual(["acc-x"]);
    expect(selectAccounts(store.accounts, ["acc-ig"]).map((a) => a.accountId)).toEqual(["acc-ig"]);
    expect(() => selectAccounts([{ accountId: "y", platform: "youtube" }])).toThrow(/No usable/);
    expect(runTag("abc")).toBe("[dev-smoke abc]");
  });
});

test.describe("DEV smoke against a fake deployment (MCP over HTTP, REST, browser)", () => {
  async function live(options: FakeOptions, artifactsDir: string, trace = false) {
    const store = new FakeStore(options);
    const host = await serveFake(store);
    try {
      const cfg = readDevSmokeEnv({
        E2E_DEV_BASE_URL: host.url,
        E2E_DEV_MCP_TOKEN: FAKE_TOKEN,
        E2E_DEV_STORAGE_STATE: b64(fakeStorageState()),
        E2E_DEV_ARTIFACTS_DIR: artifactsDir,
        E2E_DEV_RUN_ID: "fake-run",
        ...(trace ? { E2E_DEV_TRACE: "1" } : {}),
      });
      const report = await runDevSmokeLive(cfg, () => {});
      return { store, report, requests: host.requests };
    } finally {
      await host.close();
      delete process.env[MCP_TOKEN_ENV];
    }
  }

  test("all cases pass and the deployment is left clean", async ({}, testInfo) => {
    test.setTimeout(90_000);
    const dir = testInfo.outputPath("artifacts");
    const { store, report, requests } = await live({ bigBang: true }, dir);
    expect(statuses(report), JSON.stringify(report.results, null, 2)).toEqual({
      setup: "pass",
      a: "pass",
      b: "pass",
      c: "pass",
      d: "pass",
      e: "pass",
    });
    expect(store.posts.size + store.categories.size + store.published).toBe(0);
    expect(requests).toContain("PATCH /api/v1/posts/post-1");
    expect(requests).toContain("GET /posts/post-1/edit");
    expect(existsSync(path.join(dir, "summary.json"))).toBe(true);
    expect(existsSync(path.join(dir, "ui-trace.zip"))).toBe(false);
  });

  test("a web composer that tries to publish is blocked, and cleanup still runs", async ({}, testInfo) => {
    test.setTimeout(90_000);
    const dir = testInfo.outputPath("artifacts");
    const { store, report, requests } = await live({ uiMode: "now" }, dir, true);
    expect(statuses(report)).toMatchObject({ a: "fail", b: "pass", c: "pass", d: "skip", e: "pass" });
    expect(report.results.find((r) => r.id === "a")!.detail).toMatch(/postingMode "now"/);
    expect(requests.some((r) => r.startsWith("PATCH"))).toBe(false);
    expect(store.published).toBe(0);
    expect(store.posts.size).toBe(0);
    expect(existsSync(path.join(dir, "ui-trace.zip"))).toBe(true);
    expect(existsSync(path.join(dir, "ui-draft-edit.png"))).toBe(true);
  });
});
