// Safety rails for the nightly DEV smoke suite. Every MCP tool call and REST
// write passes through these checks before it leaves the process, so a bug in
// a case cannot publish, schedule soon, or touch data the run did not create.

export const DEFAULT_DEV_BASE_URL = "https://dev.simplepost.social";
/** Remote hosts the suite may contact. Anything else is refused. */
export const DEV_HOST_ALLOWLIST: readonly string[] = ["dev.simplepost.social"];
/** Loopback hosts for local runs against `yarn dev`. HTTP is accepted only here. */
export const LOCAL_HOSTS: readonly string[] = ["localhost", "127.0.0.1"];
/** Production hosts are refused even if someone adds them to the allowlist. */
export const PRODUCTION_HOSTS: readonly string[] = [
  "app.simplepost.social",
  "simplepost.social",
  "www.simplepost.social",
];

export const MIN_SCHEDULE_DAYS = 60;
export const DEFAULT_SCHEDULE_DAYS = 75;
const DAY_MS = 86_400_000;

export class SmokeSafetyError extends Error {
  override name = "SmokeSafetyError";
}

/** Returns the normalized origin, or throws when the URL is not an allowed DEV/local target. */
export function assertDevTarget(value: string, allowlist: readonly string[] = DEV_HOST_ALLOWLIST): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new SmokeSafetyError(`E2E_DEV_BASE_URL is not a valid URL: ${JSON.stringify(value)}`);
  }
  const host = url.hostname.toLowerCase();
  if (PRODUCTION_HOSTS.includes(host.replace(/\.$/, "")))
    throw new SmokeSafetyError(`Refusing to run the DEV smoke suite against production (${host}).`);
  const local = LOCAL_HOSTS.includes(host);
  if (!local && !allowlist.includes(host))
    throw new SmokeSafetyError(`Refusing unknown host ${host}. Allowed: ${[...allowlist, ...LOCAL_HOSTS].join(", ")}.`);
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash)
    throw new SmokeSafetyError("E2E_DEV_BASE_URL must be an origin without credentials, path, query or fragment.");
  if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
    throw new SmokeSafetyError(`Remote DEV targets must use HTTPS (got ${url.protocol}//${host}).`);
  return url.origin;
}

/** A schedule time `days` ahead of `now`, rounded up to the next 5 minutes. */
export function smokeScheduleTime(now: number, days = DEFAULT_SCHEDULE_DAYS): string {
  if (!Number.isFinite(days) || days < MIN_SCHEDULE_DAYS)
    throw new SmokeSafetyError(`Smoke schedules must be at least ${MIN_SCHEDULE_DAYS} days out (got ${days}).`);
  const step = 5 * 60_000;
  return new Date(Math.ceil((now + days * DAY_MS) / step) * step).toISOString();
}

export function assertFarFuture(value: unknown, now: number, what = "scheduledFor"): void {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(at))
    throw new SmokeSafetyError(`${what} must be an ISO datetime (got ${JSON.stringify(value)}).`);
  if (at - now < MIN_SCHEDULE_DAYS * DAY_MS)
    throw new SmokeSafetyError(
      `${what} ${value} is less than ${MIN_SCHEDULE_DAYS} days out; the smoke suite never schedules that soon.`,
    );
}

/** Resources this run created. Destructive calls may target only these. */
export type Owned = { posts: ReadonlySet<string>; categories: ReadonlySet<string> };

type Args = Record<string, unknown>;

const READ_TOOLS = new Set(["list_accounts", "inspect_posts", "get_schedule", "list_post_categories"]);

function assertNoAdvancedTiming(args: Args, tool: string) {
  for (const key of ["accountSchedules", "repeatDates", "repeatRule"])
    if (args[key] !== undefined && args[key] !== null)
      throw new SmokeSafetyError(`${tool}: ${key} is not allowed in the smoke suite.`);
}

/** Validates a post-shaped write (MCP create/update or REST POST/PATCH). */
function assertSafePostWrite(args: Args, now: number, tool: string, create: boolean) {
  assertNoAdvancedTiming(args, tool);
  const mode = args.postingMode;
  if (create && mode === undefined)
    throw new SmokeSafetyError(
      `${tool}: postingMode must be explicit ("draft" or "schedule"); the default may publish.`,
    );
  if (mode !== undefined && mode !== "draft" && mode !== "schedule")
    throw new SmokeSafetyError(`${tool}: postingMode ${JSON.stringify(mode)} is refused; only draft or schedule.`);
  if (mode === "schedule") assertFarFuture(args.scheduledFor, now, `${tool} scheduledFor`);
  // A scheduledFor without a mode moves an update to scheduled; it still has to be far out.
  else if (mode === undefined && args.scheduledFor !== undefined)
    assertFarFuture(args.scheduledFor, now, `${tool} scheduledFor`);
}

/** Throws unless the MCP tool call is a read, a draft, a far-future schedule, or cleanup of owned data. */
export function guardMcpCall(name: string, args: Args, now: number, owned: Owned): void {
  if (READ_TOOLS.has(name)) return;
  switch (name) {
    case "create_post":
      return assertSafePostWrite(args, now, name, true);
    case "update_scheduled_post":
      if (typeof args.postId !== "string" || !owned.posts.has(args.postId))
        throw new SmokeSafetyError(`${name}: post ${String(args.postId)} was not created by this run.`);
      return assertSafePostWrite(args, now, name, false);
    case "discard_scheduled_post":
      if (typeof args.postId !== "string" || !owned.posts.has(args.postId))
        throw new SmokeSafetyError(`${name}: post ${String(args.postId)} was not created by this run.`);
      return;
    case "create_post_category":
      if (args.workspaceId !== undefined) throw new SmokeSafetyError(`${name}: only the Personal workspace is used.`);
      return;
    case "delete_post_category":
      if (typeof args.categoryId !== "string" || !owned.categories.has(args.categoryId))
        throw new SmokeSafetyError(`${name}: category ${String(args.categoryId)} was not created by this run.`);
      return;
    default:
      throw new SmokeSafetyError(`MCP tool ${name} is not allowed in the DEV smoke suite.`);
  }
}

/** Throws unless the scheduler REST request is a read or a safe write on data this run owns. */
export function guardRestRequest(method: string, route: string, body: unknown, now: number, owned: Owned): void {
  const verb = method.toUpperCase();
  if (verb === "GET" || verb === "HEAD") return;
  const path = route.split("?")[0];
  const args = (body && typeof body === "object" ? body : {}) as Args;
  if (verb === "POST" && path === "/api/v1/posts") return assertSafePostWrite(args, now, "POST /api/v1/posts", true);
  const match = /^\/api\/v1\/posts\/([^/]+)$/.exec(path);
  if (match && (verb === "PATCH" || verb === "DELETE")) {
    const id = decodeURIComponent(match[1]);
    if (!owned.posts.has(id)) throw new SmokeSafetyError(`${verb} ${path}: post was not created by this run.`);
    if (verb === "PATCH") assertSafePostWrite(args, now, `PATCH ${path}`, false);
    return;
  }
  const category = /^\/api\/v1\/categories\/([^/]+)$/.exec(path);
  if (category && verb === "DELETE") {
    if (!owned.categories.has(decodeURIComponent(category[1])))
      throw new SmokeSafetyError(`${verb} ${path}: category was not created by this run.`);
    return;
  }
  throw new SmokeSafetyError(`${verb} ${path} is not allowed in the DEV smoke suite.`);
}
