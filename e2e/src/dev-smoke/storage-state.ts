import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export type StorageState = {
  cookies: Array<{ name: string; value: string; domain: string; path?: string } & Record<string, unknown>>;
  origins: Array<{ origin: string } & Record<string, unknown>>;
};

function parseState(text: string, source: string): StorageState {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`E2E_DEV_STORAGE_STATE (${source}) is not valid JSON.`);
  }
  const state = value as Partial<StorageState> | null;
  if (!state || typeof state !== "object" || !Array.isArray(state.cookies))
    throw new Error(`E2E_DEV_STORAGE_STATE (${source}) is not a Playwright storageState: missing cookies[].`);
  for (const cookie of state.cookies)
    if (!cookie || typeof cookie.name !== "string" || typeof cookie.value !== "string" || !cookie.domain)
      throw new Error(`E2E_DEV_STORAGE_STATE (${source}) has a malformed cookie entry.`);
  if (state.origins !== undefined && !Array.isArray(state.origins))
    throw new Error(`E2E_DEV_STORAGE_STATE (${source}) has a malformed origins entry.`);
  return { cookies: state.cookies, origins: state.origins ?? [] };
}

/**
 * Accepts a file path, raw JSON, or base64 (standard or URL-safe) of a
 * Playwright storageState, so CI can pass the whole session as one secret.
 */
export function decodeStorageState(
  value: string | undefined,
  exists: (file: string) => boolean = existsSync,
  read: (file: string) => string = (file) => readFileSync(file, "utf8"),
): StorageState {
  const raw = value?.trim();
  if (!raw) throw new Error("Set E2E_DEV_STORAGE_STATE to a storageState file path or its base64 JSON.");
  if (raw.startsWith("{")) return parseState(raw, "inline JSON");
  if (raw.length < 4096 && exists(raw)) return parseState(read(raw), "file");
  const compact = raw.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact))
    throw new Error("E2E_DEV_STORAGE_STATE is neither an existing file nor base64 text.");
  return parseState(Buffer.from(compact, "base64").toString("utf8"), "base64");
}

function cookieMatches(domain: string, host: string) {
  const d = domain.replace(/^\./, "").toLowerCase();
  return host === d || host.endsWith(`.${d}`);
}

/** Fails early when the saved session belongs to a different host (for example a production session). */
export function assertStateForHost(state: StorageState, host: string): void {
  if (!state.cookies.some((cookie) => cookieMatches(cookie.domain, host.toLowerCase())))
    throw new Error(
      `E2E_DEV_STORAGE_STATE has no cookies for ${host}. Sign in to that deployment with the setup script and export its session.`,
    );
}

/** Secret values that must never appear in logs or artifacts. */
export function stateSecrets(state: StorageState): string[] {
  return state.cookies.map((cookie) => cookie.value).filter((value) => value.length >= 6);
}

/**
 * The server decides whether a session is still valid: better-auth extends it
 * on use, but an exported cookie keeps the expiry it had at export time and
 * Playwright would silently drop it. Load the copy as session cookies instead.
 */
export function withSessionCookies(state: StorageState): StorageState {
  return { ...state, cookies: state.cookies.map((cookie) => ({ ...cookie, expires: -1 })) };
}

/** Writes the state to a private temp file (0600). Call dispose() in finally. */
export async function materializeStorageState(state: StorageState) {
  const dir = await mkdtemp(path.join(tmpdir(), "simplepost-dev-smoke-"));
  const file = path.join(dir, "storage-state.json");
  await writeFile(file, JSON.stringify(state), { mode: 0o600 });
  await chmod(file, 0o600);
  return { path: file, dispose: () => rm(dir, { recursive: true, force: true }) };
}
