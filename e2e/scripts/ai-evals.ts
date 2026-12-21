import { chatgptProvider } from "../src/ai-evals/chatgpt.js";
import { claudeProvider } from "../src/ai-evals/claude.js";
import { readAiEvalEnv } from "../src/ai-evals/config.js";
import { summarize, writeReport } from "../src/ai-evals/report.js";
import { formatSummary, oracleProvider, runAiEvals } from "../src/ai-evals/runner.js";
import { SCENARIOS } from "../src/ai-evals/scenarios.js";
import { connectMcp } from "../src/ai-evals/tools.js";
import type { AssistantProvider } from "../src/ai-evals/assistant.js";

// Real assistants (Claude Haiku 5.5 and GPT-6 Luna by default) against the DEV
// MCP server. Local only, never in CI, never against production; every run
// costs API credits. See AI_EVALS.md.

let config;
try {
  config = readAiEvalEnv();
} catch (error) {
  console.error(`AI evals not started: ${(error as Error).message}`);
  process.exit(2);
}
const scenarios = SCENARIOS.filter((s) => !config.only || config.only.includes(s.id));
if (!scenarios.length) {
  console.error(
    `AI evals not started: E2E_AI_EVAL_ONLY matched no scenario (${SCENARIOS.map((s) => s.id).join(", ")})`,
  );
  process.exit(2);
}
const providers: AssistantProvider[] = config.providers.map((name) =>
  name === "claude"
    ? claudeProvider({ model: config.claudeModel, effort: config.claudeEffort, apiKey: config.anthropicKey })
    : name === "chatgpt"
      ? chatgptProvider({ model: config.openaiModel, apiKey: config.openaiKey })
      : oracleProvider,
);
console.log(
  `AI evals ${config.runId} against ${config.origin}: ${providers.map((p) => `${p.name} (${p.model})`).join(", ")}, ${scenarios.length} scenario(s) x ${config.runs} run(s)`,
);
const connection = await connectMcp(config.origin, config.mcpToken).catch((error: Error) => {
  console.error(
    /\b401\b|unauthori[sz]ed|invalid_token/i.test(error.message)
      ? `AI evals not started: MCP token rejected; refresh it (tokens last 90 days). ${error.message}`
      : `AI evals not started: cannot connect to ${config.origin}/mcp: ${error.message}`,
  );
  process.exit(1);
});
try {
  const result = await runAiEvals({
    connection,
    providers,
    scenarios,
    runs: config.runs,
    runId: config.runId,
    timeZone: config.timeZone,
    accountIds: config.accountIds,
    log: (line) => console.log(line),
  });
  const report = summarize(result.runs, config.origin, config.runs);
  const paths = writeReport(report, config.reportDir, [config.mcpToken, config.anthropicKey, config.openaiKey]);
  const t = report.totals;
  console.log(`\nAccount: ${result.account.platform} ${result.account.accountId}\n`);
  console.log(formatSummary(result.runs));
  console.log(
    `\n${t.passed}/${t.total} passed · ${t.inputTokens} in / ${t.outputTokens} out tokens · ${t.costUsd === undefined ? "cost n/a" : `about $${t.costUsd.toFixed(4)}`}`,
  );
  console.log(`Report: ${paths.html}`);
  if (result.leftovers.length) console.error(`Cleanup left something behind:\n${result.leftovers.join("\n")}`);
  process.exitCode = t.passed === t.total && !result.leftovers.length ? 0 : 1;
} finally {
  await connection.close().catch(() => {});
}
