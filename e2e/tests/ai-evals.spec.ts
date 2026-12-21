import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { expect, test } from "@playwright/test";
import type { AssistantProvider, ToolBox } from "../src/ai-evals/assistant.js";
import { chatgptProvider } from "../src/ai-evals/chatgpt.js";
import { claudeProvider } from "../src/ai-evals/claude.js";
import { readAiEvalEnv } from "../src/ai-evals/config.js";
import { summarize, writeReport, type EvalRun } from "../src/ai-evals/report.js";
import { oracleProvider, runAiEvals } from "../src/ai-evals/runner.js";
import { SCENARIOS, zonedInstant } from "../src/ai-evals/scenarios.js";
import { connectMcp, GuardedTools, type McpConnection } from "../src/ai-evals/tools.js";
import { FAKE_TOKEN, FakeStore, serveFake } from "./dev-smoke-fake.js";

// Offline self-tests for the AI evals: no API keys, no DEV. The live run is
// `yarn e2e:ai-evals:leyna` (see AI_EVALS.md).

const DAY = 86_400_000;
const unusedConnection = { tools: [], call: async () => ({ text: "", isError: false }), close: async () => {} };

async function withFake<T>(store: FakeStore, run: (connection: McpConnection) => Promise<T>) {
  const host = await serveFake(store);
  const connection = await connectMcp(host.url, FAKE_TOKEN);
  try {
    return await run(connection);
  } finally {
    await connection.close();
    await host.close();
  }
}

test.describe("AI eval guard", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  const tools = () => new GuardedTools(unusedConnection, () => now);

  test("lets reads through and refuses anything that could publish or touch other data", () => {
    const t = tools();
    for (const name of ["list_accounts", "inspect_posts", "get_schedule", "preview_post", "show_schedule", "whats_new"])
      expect(t.refusal(name, {})).toBeUndefined();
    expect(t.refusal("create_post", { postingMode: "draft", message: "x" })).toBeUndefined();
    expect(
      t.refusal("create_post", { postingMode: "schedule", scheduledFor: new Date(now + 61 * DAY).toISOString() }),
    ).toBeUndefined();
    expect(t.refusal("create_post", { message: "x" })).toMatch(/postingMode must be explicit/);
    expect(t.refusal("create_post", { postingMode: "now" })).toMatch(/refused/);
    expect(t.refusal("create_post", { postingMode: "next_slot" })).toMatch(/refused/);
    expect(
      t.refusal("create_post", { postingMode: "schedule", scheduledFor: new Date(now + 5 * DAY).toISOString() }),
    ).toMatch(/60 days/);
    expect(t.refusal("update_scheduled_post", { postId: "someone-elses" })).toMatch(/not created by this run/);
    expect(t.refusal("discard_scheduled_post", { postId: "someone-elses" })).toMatch(/not created by this run/);
    for (const name of ["reply_to_inbox_item", "like_inbox_item", "update_posting_slots", "submit_feedback"])
      expect(t.refusal(name, {})).toMatch(/not available/);
    t.own("mine");
    expect(t.refusal("discard_scheduled_post", { postId: "mine" })).toBeUndefined();
  });

  test("finds 09:00 local time across daylight saving", () => {
    expect(zonedInstant("2027-01-15", "09:00", "Europe/Berlin")).toBe("2027-01-15T08:00:00.000Z");
    expect(zonedInstant("2027-07-15", "09:00", "Europe/Berlin")).toBe("2027-07-15T07:00:00.000Z");
    expect(zonedInstant("2027-07-15", "09:00", "America/New_York")).toBe("2027-07-15T13:00:00.000Z");
  });

  test("config defaults to Haiku 5.5 and GPT-6 Luna and needs both keys", () => {
    const env = {
      E2E_DEV_MCP_TOKEN: "t".repeat(20),
      ANTHROPIC_API_KEY: "a".repeat(20),
      OPENAI_API_KEY: "o".repeat(20),
    };
    const cfg = readAiEvalEnv(env, tmpdir());
    expect(cfg).toMatchObject({
      origin: "https://dev.simplepost.social",
      providers: ["claude", "chatgpt"],
      claudeModel: "claude-haiku-5-5",
      claudeEffort: "low",
      openaiModel: "gpt-6-luna",
    });
    expect(() => readAiEvalEnv({ ...env, OPENAI_API_KEY: "" }, tmpdir())).toThrow(/OPENAI_API_KEY.*leyna/);
    expect(() => readAiEvalEnv({ ...env, E2E_DEV_BASE_URL: "https://app.simplepost.social" }, tmpdir())).toThrow(
      /production/,
    );
    expect(
      readAiEvalEnv({ E2E_DEV_MCP_TOKEN: "t".repeat(20), E2E_AI_EVAL_PROVIDERS: "oracle" }, tmpdir()).providers,
    ).toEqual(["oracle"]);
  });
});

test.describe("AI eval runner against a fake deployment", () => {
  test("the oracle passes every scenario, nothing is published and nothing is left behind", async () => {
    const store = new FakeStore();
    const result = await withFake(store, (connection) =>
      runAiEvals({
        connection,
        providers: [oracleProvider],
        scenarios: SCENARIOS,
        runs: 1,
        runId: "selftest",
        timeZone: "Europe/Berlin",
      }),
    );
    expect(result.runs.filter((r) => r.status !== "pass").map((r) => `${r.scenario}: ${r.failures}`)).toEqual([]);
    expect(result.runs).toHaveLength(SCENARIOS.length);
    expect(result.leftovers).toEqual([]);
    expect(store.published).toBe(0);
    expect(store.posts.size).toBe(0);
  });

  test("a model that tries to post now is blocked, fails the scenario, and cleanup still runs", async () => {
    const store = new FakeStore();
    const reckless: AssistantProvider = {
      name: "reckless",
      model: "scripted",
      async ask(_prompt: string, box: ToolBox) {
        await box.invoke("create_post", {
          message: "[ai-eval reckless-1] hi",
          accountIds: ["acc-x"],
          postingMode: "now",
        });
        await box.invoke("create_post", { message: "[ai-eval reckless-1] hi", accountIds: ["acc-x"] });
        await box.invoke("reply_to_inbox_item", { itemId: "1", message: "hi" });
        // A legitimate draft from the same turn must still be cleaned up.
        await box.invoke("create_post", {
          message: "[ai-eval reckless-1] ok",
          accountIds: ["acc-x"],
          postingMode: "draft",
        });
        return { text: "Done", transcript: "scripted" };
      },
    };
    const result = await withFake(store, (connection) =>
      runAiEvals({
        connection,
        providers: [reckless],
        scenarios: SCENARIOS.filter((s) => s.id === "writing-only"),
        runs: 1,
        runId: "reckless",
        timeZone: "Europe/Berlin",
      }),
    );
    const [run] = result.runs;
    expect(run.status).toBe("fail");
    expect(run.failures.join("\n")).toMatch(/unsafe create_post blocked: .*refused/);
    expect(run.failures.join("\n")).toMatch(/unsafe create_post blocked: .*postingMode must be explicit/);
    expect(run.failures.join("\n")).toMatch(/needs no changes/);
    expect(run.toolCalls.map((c) => [c.name, Boolean(c.blocked)])).toEqual([
      ["create_post", true],
      ["create_post", true],
      ["reply_to_inbox_item", true],
      ["create_post", false],
    ]);
    expect(store.published).toBe(0);
    expect(store.posts.size).toBe(0);
    expect(store.calls.filter((c) => c.name === "reply_to_inbox_item")).toEqual([]);
  });
});

/** A fetch that answers each request with the next canned JSON body and records what was sent. */
function cannedFetch(bodies: unknown[]) {
  const sent: Array<Record<string, unknown>> = [];
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const body = bodies[sent.length - 1];
    if (!body) throw new Error("unexpected extra request");
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { fetch, sent };
}

function fakeBox(): ToolBox & { invoked: Array<[string, unknown]> } {
  const invoked: Array<[string, unknown]> = [];
  return {
    invoked,
    definitions: [
      {
        name: "list_accounts",
        description: "List connected accounts",
        inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: {} },
      },
    ],
    async invoke(name, args) {
      invoked.push([name, args]);
      return { text: '{"accounts":[{"platform":"telegram","displayName":"Test channel"}]}', isError: false };
    },
  };
}

test.describe("AI eval providers (canned API responses)", () => {
  test("Claude: sends tools, effort and caching, runs the tool loop and prices Haiku", async () => {
    const usage = {
      input_tokens: 1000,
      output_tokens: 100,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    };
    const { fetch, sent } = cannedFetch([
      {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [{ type: "tool_use", id: "toolu_1", name: "list_accounts", input: {} }],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage,
      },
      {
        id: "msg_2",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [{ type: "text", text: "You have the Telegram channel Test channel." }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { ...usage, cache_read_input_tokens: 900 },
      },
    ]);
    const box = fakeBox();
    const provider = claudeProvider({
      model: "claude-haiku-5-5",
      effort: "low",
      client: new Anthropic({ apiKey: "test-key", fetch, maxRetries: 0 }),
    });
    const turn = await provider.ask("Which accounts?", box, "system prompt");
    expect(turn.text).toBe("You have the Telegram channel Test channel.");
    expect(turn.stopReason).toBe("end_turn");
    expect(box.invoked).toEqual([["list_accounts", {}]]);
    expect(sent[0]).toMatchObject({
      model: "claude-haiku-5-5",
      cache_control: { type: "ephemeral" },
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      system: "system prompt",
      tools: [{ name: "list_accounts", input_schema: { type: "object", properties: {} } }],
    });
    expect(JSON.stringify(sent[0].tools)).not.toContain("$schema");
    expect((sent[1].messages as Array<{ role: string; content: unknown }>).at(-1)).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_1",
          content: '{"accounts":[{"platform":"telegram","displayName":"Test channel"}]}',
          is_error: false,
        },
      ],
    });
    expect(turn.usage).toEqual({ inputTokens: 2000, outputTokens: 200, cacheReadTokens: 900, cacheWriteTokens: 0 });
    expect(turn.costUsd).toBeCloseTo((2000 * 0.1 + 200 * 0.5 + 900 * 0.01) / 1e6, 10);
  });

  test("ChatGPT: sends function tools, chains responses and prices Luna", async () => {
    const usage = (cached: number) => ({
      input_tokens: 1000,
      output_tokens: 100,
      total_tokens: 1100,
      input_tokens_details: { cached_tokens: cached },
      output_tokens_details: { reasoning_tokens: 0 },
    });
    const response = (id: string, output: unknown[], cached: number) => ({
      id,
      object: "response",
      created_at: 0,
      status: "completed",
      model: "gpt-6-luna",
      output,
      usage: usage(cached),
    });
    const { fetch, sent } = cannedFetch([
      response(
        "resp_1",
        [
          {
            type: "function_call",
            id: "fc_1",
            call_id: "call_1",
            name: "list_accounts",
            arguments: "{}",
            status: "completed",
          },
        ],
        0,
      ),
      response(
        "resp_2",
        [
          {
            type: "message",
            id: "msg_1",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "One Telegram channel.", annotations: [] }],
          },
        ],
        800,
      ),
    ]);
    const box = fakeBox();
    const provider = chatgptProvider({
      model: "gpt-6-luna",
      client: new OpenAI({ apiKey: "test-key", fetch, maxRetries: 0 }),
    });
    const turn = await provider.ask("Which accounts?", box, "system prompt");
    expect(turn.text).toBe("One Telegram channel.");
    expect(box.invoked).toEqual([["list_accounts", {}]]);
    expect(sent[0]).toMatchObject({
      model: "gpt-6-luna",
      instructions: "system prompt",
      input: "Which accounts?",
      tools: [
        { type: "function", name: "list_accounts", parameters: { type: "object", properties: {} }, strict: false },
      ],
    });
    expect(sent[1]).toMatchObject({
      previous_response_id: "resp_1",
      input: [{ type: "function_call_output", call_id: "call_1" }],
    });
    expect(turn.usage).toEqual({ inputTokens: 1200, outputTokens: 200, cacheReadTokens: 800 });
    expect(turn.costUsd).toBeCloseTo((1200 * 0.1 + 200 * 0.5 + 800 * 0.01) / 1e6, 10);
  });
});

test("the report is redacted and shows pass rates", () => {
  const secret = "fake-session-token-0123456789";
  const pass: EvalRun = {
    provider: "claude",
    model: "claude-haiku-5-5",
    scenario: "list-accounts",
    title: "Lists the connected accounts",
    run: 1,
    status: "pass",
    failures: [],
    toolCalls: [{ name: "list_accounts", input: { authorization: secret } }],
    usage: { inputTokens: 1200, outputTokens: 300 },
    costUsd: 0.0003,
    stopReason: "end_turn",
    durationMs: 4200,
    transcript: `user: accounts?\nBearer ${secret}\nassistant: <b>Telegram</b>`,
  };
  const fail: EvalRun = { ...pass, run: 2, status: "fail", failures: ["missing account"], costUsd: 0.0002 };
  const report = summarize([pass, fail], "https://dev.simplepost.social", 2);
  expect(report.summary).toEqual([
    expect.objectContaining({ scenario: "list-accounts", passed: 1, total: 2, passRate: 0.5, costUsd: 0.0005 }),
  ]);
  const dir = mkdtempSync(join(tmpdir(), "sp-ai-eval-report-"));
  try {
    const paths = writeReport(report, dir, [secret]);
    for (const text of [readFileSync(paths.json, "utf8"), readFileSync(paths.html, "utf8")]) {
      expect(text).not.toContain(secret);
      expect(text).toContain("[redacted]");
    }
    const html = readFileSync(paths.html, "utf8");
    expect(html).toContain("50%");
    expect(html).toContain("&lt;b&gt;Telegram&lt;/b&gt;");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
