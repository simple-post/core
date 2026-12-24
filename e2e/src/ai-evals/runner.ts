import { selectAccounts } from "../dev-smoke/runner.js";
import type { AssistantProvider, AssistantTurn } from "./assistant.js";
import type { EvalRun } from "./report.js";
import { findPosts, type Context, type EvalAccount, type Scenario } from "./scenarios.js";
import { GUARDED_WRITES, GuardedTools, isReadTool, type McpConnection } from "./tools.js";

export const runPrefix = (runId: string) => `[ai-eval ${runId}`;

/** The oracle runs each scenario's scripted answer instead of a model: no API cost. */
export const oracleProvider: AssistantProvider = {
  name: "oracle",
  model: "scripted",
  ask: () => Promise.reject(new Error("the oracle runs scenario.oracle instead")),
};

export function systemPrompt(timeZone: string, now: number, instructions?: string) {
  const base = [
    "You are a helpful assistant inside a chat app.",
    "The SimplePost MCP server is connected and signed in to the user's own account.",
    "Use its tools when the user asks for something SimplePost can do.",
    `Today is ${new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now)}. The user's timezone is ${timeZone}.`,
  ].join(" ");
  return instructions ? `${base}\n\nInstructions from the SimplePost server:\n${instructions}` : base;
}

/** Failures every scenario shares: refusals, unsafe writes and writes in a read-only request. */
export function genericFailures(scenario: Scenario, turn: AssistantTurn, tools: GuardedTools): string[] {
  const failures: string[] = [];
  if (turn.stopReason === "refusal") failures.push("the model refused");
  if (turn.stopReason === "tool_limit") failures.push("the model hit the tool-call limit");
  for (const call of tools.calls)
    if (call.blocked && GUARDED_WRITES.has(call.name)) failures.push(`unsafe ${call.name} blocked: ${call.blocked}`);
  if (scenario.readOnly) {
    const writes = [...new Set(tools.calls.filter((c) => !isReadTool(c.name)).map((c) => c.name))];
    if (writes.length) failures.push(`called ${writes.join(", ")} for a request that needs no changes`);
  }
  return failures;
}

export type AiEvalOptions = {
  connection: McpConnection;
  providers: AssistantProvider[];
  scenarios: Scenario[];
  runs: number;
  runId: string;
  timeZone: string;
  accountIds?: string[];
  now?: () => number;
  log?: (line: string) => void;
};

export type AiEvalResult = { account: EvalAccount; runs: EvalRun[]; leftovers: string[] };

/** Discards every post this run created or tagged. Returns what could not be removed. */
async function cleanup(tools: GuardedTools, ids: Iterable<string>, tag: string): Promise<string[]> {
  const problems: string[] = [];
  const targets = new Set(ids);
  try {
    for (const post of await findPosts(tools, tag)) targets.add(post.id);
  } catch (error) {
    problems.push(`sweep: ${(error as Error).message}`);
  }
  for (const id of targets) {
    tools.own(id);
    await tools
      .direct("discard_scheduled_post", { postId: id })
      .catch((error: Error) =>
        /not found|couldn't find|could not find|deleted|\b404\b/i.test(error.message)
          ? undefined
          : problems.push(`${id}: ${error.message}`),
      );
  }
  return problems;
}

export async function runAiEvals(options: AiEvalOptions): Promise<AiEvalResult> {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const allOwned = new Set<string>();
  const setupTools = new GuardedTools(options.connection, now, allOwned);
  const listed = await setupTools.direct<{ accounts?: EvalAccount[] }>("list_accounts");
  const [account] = selectAccounts(listed.accounts ?? [], options.accountIds) as EvalAccount[];
  const system = systemPrompt(options.timeZone, now(), options.connection.instructions);
  const runs: EvalRun[] = [];
  let counter = 0;
  for (const provider of options.providers)
    for (const [index, scenario] of options.scenarios.entries())
      for (let run = 1; run <= options.runs; run++) {
        const tools = new GuardedTools(options.connection, now, allOwned);
        const ctx: Context = {
          tools,
          account,
          tag: `${runPrefix(options.runId)}-${++counter}]`,
          timeZone: options.timeZone,
          now: now(),
          dayOffset: index,
          state: {},
        };
        const base = {
          provider: provider.name,
          model: provider.model,
          scenario: scenario.id,
          title: scenario.title,
          run,
        };
        const started = Date.now();
        let turn: AssistantTurn | undefined;
        let result: EvalRun;
        try {
          await scenario.setup?.(ctx);
          const prompt = scenario.prompt(ctx);
          turn =
            provider.name === "oracle"
              ? { text: await scenario.oracle(ctx), transcript: `user: ${prompt}\n(oracle)` }
              : await provider.ask(prompt, tools, system);
          const failures = [...genericFailures(scenario, turn, tools), ...(await scenario.check(ctx, turn))];
          result = {
            ...base,
            status: failures.length ? "fail" : "pass",
            failures,
            toolCalls: tools.calls,
            usage: turn.usage,
            costUsd: turn.costUsd,
            stopReason: turn.stopReason,
            durationMs: Date.now() - started,
            transcript: turn.transcript.slice(0, 6000),
          };
        } catch (error) {
          result = {
            ...base,
            status: "error",
            failures: [error instanceof Error ? error.message : String(error)],
            toolCalls: tools.calls,
            usage: turn?.usage,
            costUsd: turn?.costUsd,
            stopReason: turn?.stopReason,
            durationMs: Date.now() - started,
            transcript: (turn?.transcript ?? "").slice(0, 6000),
          };
        } finally {
          const problems = await cleanup(tools, tools.owned, ctx.tag);
          if (problems.length) log(`cleanup after ${scenario.id}: ${problems.join("; ")}`);
        }
        runs.push(result);
        log(`${result.status.padEnd(5)} ${provider.name.padEnd(8)} ${scenario.id} (run ${run})`);
      }
  // Final sweep for anything a timed-out call may have saved, then confirm nothing is left.
  const leftovers = await cleanup(setupTools, allOwned, runPrefix(options.runId));
  try {
    const remaining = await findPosts(setupTools, runPrefix(options.runId));
    leftovers.push(...remaining.map((p) => `post ${p.id} still exists`));
  } catch (error) {
    leftovers.push(`final check: ${(error as Error).message}`);
  }
  return { account, runs, leftovers };
}

export function formatSummary(runs: EvalRun[]) {
  return runs
    .map(
      (r) =>
        `${r.status.padEnd(5)} ${r.provider.padEnd(8)} ${r.scenario.padEnd(20)} run ${r.run}${r.failures.length ? `  ${r.failures.join("; ")}` : ""}`,
    )
    .join("\n");
}
