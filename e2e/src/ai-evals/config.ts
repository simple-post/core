import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { assertDevTarget, DEFAULT_DEV_BASE_URL } from "../dev-smoke/guards.js";
import { RUN_ID_PATTERN } from "../dev-smoke/runner.js";
import type { ClaudeEffort } from "./claude.js";

/**
 * The only place the AI evals read the environment. API keys come from the
 * Leyna bundle (`yarn e2e:ai-evals:leyna`); the MCP token is the DEV smoke
 * test user's (E2E_DEV_MCP_TOKEN, or .local/dev/mcp-token.json from mcp-auth).
 */
export type AiEvalConfig = {
  origin: string;
  mcpToken: string;
  providers: string[];
  claudeModel: string;
  claudeEffort: ClaudeEffort;
  openaiModel: string;
  anthropicKey?: string;
  /** Use the `ant auth login` profile when there is no ANTHROPIC_API_KEY. */
  anthropicProfile: boolean;
  openaiKey?: string;
  runs: number;
  only?: string[];
  timeZone: string;
  accountIds?: string[];
  runId: string;
  reportDir: string;
};

const PROVIDERS = ["claude", "chatgpt", "oracle"];
const EFFORTS: ClaudeEffort[] = ["low", "medium", "high", "xhigh", "max"];
const list = (value?: string) =>
  value
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function tokenFromFile(cwd: string): string | undefined {
  try {
    const file = JSON.parse(readFileSync(path.join(cwd, ".local/dev/mcp-token.json"), "utf8")) as {
      access_token?: string;
    };
    return file.access_token?.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function readAiEvalEnv(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): AiEvalConfig {
  const origin = assertDevTarget(env.E2E_DEV_BASE_URL?.trim() || DEFAULT_DEV_BASE_URL);
  const providers = list(env.E2E_AI_EVAL_PROVIDERS) ?? ["claude", "chatgpt"];
  const unknown = providers.filter((p) => !PROVIDERS.includes(p));
  if (unknown.length)
    throw new Error(`E2E_AI_EVAL_PROVIDERS: unknown ${unknown.join(", ")} (use ${PROVIDERS.join(", ")})`);
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim() || undefined;
  const anthropicProfile = env.E2E_AI_EVAL_USE_ANT_PROFILE === "1";
  const openaiKey = env.OPENAI_API_KEY?.trim() || undefined;
  const missing: string[] = [];
  if (providers.includes("claude") && !anthropicKey && !anthropicProfile) missing.push("ANTHROPIC_API_KEY");
  if (providers.includes("chatgpt") && !openaiKey) missing.push("OPENAI_API_KEY");
  if (missing.length)
    throw new Error(
      `${missing.join(" and ")} not set. Run through \`yarn e2e:ai-evals:leyna\`, which loads them from the Leyna bundle simplepost-e2e/dev.`,
    );
  const mcpToken = env.E2E_DEV_MCP_TOKEN?.trim() || tokenFromFile(cwd);
  if (!mcpToken)
    throw new Error(
      "No MCP token for the DEV test user. Set E2E_DEV_MCP_TOKEN or create e2e/.local/dev/mcp-token.json (see DEV_SMOKE.md, step 3).",
    );
  const claudeEffort = (env.E2E_AI_EVAL_CLAUDE_EFFORT?.trim() || "low") as ClaudeEffort;
  if (!EFFORTS.includes(claudeEffort))
    throw new Error(`E2E_AI_EVAL_CLAUDE_EFFORT must be one of ${EFFORTS.join(", ")}`);
  const runs = Number(env.E2E_AI_EVAL_RUNS ?? 1);
  if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw new Error("E2E_AI_EVAL_RUNS must be 1-10.");
  const timeZone = env.E2E_DEV_TIME_ZONE?.trim() || "Europe/Berlin";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new Error(`E2E_DEV_TIME_ZONE is not an IANA timezone: ${timeZone}`);
  }
  const runId = env.E2E_DEV_RUN_ID?.trim() || `${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
  if (!RUN_ID_PATTERN.test(runId)) throw new Error("E2E_DEV_RUN_ID must be 1-24 letters, digits, - or _.");
  return {
    origin,
    mcpToken,
    providers,
    claudeModel: env.E2E_AI_EVAL_CLAUDE_MODEL?.trim() || "claude-haiku-5-5",
    claudeEffort,
    openaiModel: env.E2E_AI_EVAL_OPENAI_MODEL?.trim() || "gpt-6-luna",
    anthropicKey,
    anthropicProfile,
    openaiKey,
    runs,
    only: list(env.E2E_AI_EVAL_ONLY),
    timeZone,
    accountIds: list(env.E2E_DEV_ACCOUNT_IDS),
    runId,
    reportDir: path.resolve(cwd, env.E2E_AI_EVAL_REPORT_DIR?.trim() || ".local/ai-evals"),
  };
}
