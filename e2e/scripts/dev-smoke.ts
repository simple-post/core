import { appendFile } from "node:fs/promises";
import { readDevSmokeEnv, runDevSmokeLive } from "../src/dev-smoke/live.js";
import { formatTable, markdownSummary } from "../src/dev-smoke/runner.js";

// Nightly DEV parity smoke: MCP <-> web app on dev.simplepost.social.
// Creates only drafts and schedules >= 60 days out, then deletes them.
// See DEV_SMOKE.md for credentials and what each case proves.

let config;
try {
  config = readDevSmokeEnv();
} catch (error) {
  console.error(`DEV smoke not started: ${(error as Error).message}`);
  process.exit(2);
}
console.log(`DEV smoke ${config.runId} against ${config.origin} (artifacts: ${config.artifactsDir})`);
try {
  const report = await runDevSmokeLive(config);
  console.log("\n" + formatTable(report.results) + "\n");
  console.log(report.ok ? "DEV smoke passed." : "DEV smoke FAILED.");
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, markdownSummary(report, config.origin));
  process.exitCode = report.ok ? 0 : 1;
} catch (error) {
  console.error(`DEV smoke aborted: ${(error as Error).message}`);
  process.exitCode = 1;
}
