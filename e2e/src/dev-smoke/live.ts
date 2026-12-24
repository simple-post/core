import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { McpClient } from "../adapters/mcp.js";
import { configSchema } from "../config.js";
import { SchedulerApi } from "../http.js";
import { redact } from "../redact.js";
import { assertDevTarget, DEFAULT_DEV_BASE_URL, DEFAULT_SCHEDULE_DAYS, MIN_SCHEDULE_DAYS } from "./guards.js";
import { runDevSmoke, RUN_ID_PATTERN, type SmokeReport } from "./runner.js";
import {
  assertStateForHost,
  decodeStorageState,
  materializeStorageState,
  stateSecrets,
  withSessionCookies,
  type StorageState,
} from "./storage-state.js";
import { smokeBrowser } from "./ui.js";

export const MCP_TOKEN_ENV = "E2E_DEV_MCP_TOKEN";
/** SchedulerApi prefers a bearer token when its env var is set; point it at a name that is never set. */
const NO_API_TOKEN_ENV = "E2E_DEV_SMOKE_UNUSED_API_TOKEN";

export type DevSmokeConfig = {
  origin: string;
  mcpToken: string;
  storageState: StorageState;
  accountIds?: string[];
  timeZone: string;
  scheduleDays: number;
  runId: string;
  artifactsDir: string;
  headless: boolean;
  /** Playwright trace on failure. It includes the session cookie, so CI leaves it off. */
  trace: boolean;
};

export function readDevSmokeEnv(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): DevSmokeConfig {
  const origin = assertDevTarget(env.E2E_DEV_BASE_URL?.trim() || DEFAULT_DEV_BASE_URL);
  const mcpToken = env[MCP_TOKEN_ENV]?.trim();
  if (!mcpToken) throw new Error(`Set ${MCP_TOKEN_ENV} to an MCP access token for the DEV smoke user.`);
  const storageState = decodeStorageState(env.E2E_DEV_STORAGE_STATE);
  assertStateForHost(storageState, new URL(origin).hostname);
  const timeZone = env.E2E_DEV_TIME_ZONE?.trim() || "Europe/Berlin";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new Error(`E2E_DEV_TIME_ZONE is not an IANA timezone: ${timeZone}`);
  }
  const scheduleDays = Number(env.E2E_DEV_SCHEDULE_DAYS ?? DEFAULT_SCHEDULE_DAYS);
  if (!Number.isFinite(scheduleDays) || scheduleDays < MIN_SCHEDULE_DAYS)
    throw new Error(`E2E_DEV_SCHEDULE_DAYS must be at least ${MIN_SCHEDULE_DAYS}.`);
  const runId = env.E2E_DEV_RUN_ID?.trim() || `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  if (!RUN_ID_PATTERN.test(runId)) throw new Error("E2E_DEV_RUN_ID must be 1-24 letters, digits, - or _.");
  const accountIds = env.E2E_DEV_ACCOUNT_IDS?.split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return {
    origin,
    mcpToken,
    storageState,
    accountIds: accountIds?.length ? accountIds : undefined,
    timeZone,
    scheduleDays,
    runId,
    artifactsDir: path.resolve(cwd, env.E2E_DEV_ARTIFACTS_DIR?.trim() || path.join(".local/dev-smoke", runId)),
    headless: env.E2E_DEV_HEADED !== "1",
    trace: env.E2E_DEV_TRACE === "1",
  };
}

/** Runs every case against the configured deployment and writes summary.json to the artifacts directory. */
export async function runDevSmokeLive(cfg: DevSmokeConfig, log: (line: string) => void = console.log) {
  // Re-check here too: callers may build the config without readDevSmokeEnv.
  const origin = assertDevTarget(cfg.origin);
  assertStateForHost(cfg.storageState, new URL(origin).hostname);
  if (process.env[NO_API_TOKEN_ENV])
    throw new Error(`Unset ${NO_API_TOKEN_ENV}; the smoke suite uses the web session.`);
  process.env[MCP_TOKEN_ENV] = cfg.mcpToken;
  const secrets = [cfg.mcpToken, ...stateSecrets(cfg.storageState)];
  const scrub = (text: string) => secrets.reduce((out, value) => out.split(value).join("[REDACTED]"), redact(text));
  await mkdir(cfg.artifactsDir, { recursive: true });
  const state = await materializeStorageState(withSessionCookies(cfg.storageState));
  const config = configSchema.parse({
    baseUrl: origin,
    userId: "dev-smoke",
    deploymentRevision: "dev-smoke",
    accounts: {},
    mcpTokenEnv: MCP_TOKEN_ENV,
    apiTokenEnv: NO_API_TOKEN_ENV,
    schedulerStorageState: state.path,
    readTimeoutMs: 30_000,
    publishTimeoutMs: 120_000,
  });
  const client = new McpClient(config);
  let connected: Promise<void> | undefined;
  const connect = () => (connected ??= client.connect());
  const api = new SchedulerApi(config);
  const ui = smokeBrowser({
    origin,
    storageStatePath: state.path,
    artifactsDir: cfg.artifactsDir,
    now: Date.now,
    headless: cfg.headless,
    trace: cfg.trace,
  });
  let report: SmokeReport | undefined;
  try {
    report = await runDevSmoke({
      runId: cfg.runId,
      timeZone: cfg.timeZone,
      scheduleDays: cfg.scheduleDays,
      accountIds: cfg.accountIds,
      log,
      redact: scrub,
      ui,
      mcp: {
        async call<T>(name: string, args: Record<string, unknown>) {
          await connect();
          return client.call<T>(name, args);
        },
        async toolNames() {
          await connect();
          const names: string[] = [];
          let cursor: string | undefined;
          do {
            const page = await client.client.listTools(cursor ? { cursor } : undefined, {
              timeout: config.readTimeoutMs,
            });
            names.push(...page.tools.map((tool) => tool.name));
            cursor = page.nextCursor;
          } while (cursor);
          return names;
        },
      },
      rest: {
        request<T>(route: string, init: { method?: string; body?: unknown } = {}) {
          return api.request<T>(route, {
            method: init.method ?? "GET",
            ...(init.body === undefined
              ? {}
              : { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) }),
          });
        },
      },
    });
    return report;
  } finally {
    await ui.close(!report?.ok);
    await client.close().catch(() => {});
    await api.dispose();
    await state.dispose();
    if (report)
      await writeFile(
        path.join(cfg.artifactsDir, "summary.json"),
        scrub(JSON.stringify({ origin, ...report }, null, 2)) + "\n",
      );
  }
}
