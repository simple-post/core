import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { guardMcpCall, SmokeSafetyError } from "../dev-smoke/guards.js";
import type { EvalToolCall } from "./report.js";

// The assistants see SimplePost's real tool list, but every call they make runs
// here first. Reads pass through. The three post writes pass only as drafts or
// schedules at least 60 days out, and updates and deletes only on posts this run
// created (the DEV smoke guard). Everything else is refused, so a model cannot
// publish, reply, like, change settings or touch other data.

export type McpTool = { name: string; description?: string; inputSchema: Record<string, unknown> };
export type ToolOutcome = { text: string; structured?: unknown; isError: boolean };

export interface McpConnection {
  tools: McpTool[];
  /** The server's MCP instructions, which real hosts also give the model. */
  instructions?: string;
  call(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  close(): Promise<void>;
}

const READ_PREFIXES = ["get_", "list_", "inspect_", "show_", "read_", "preview_", "validate_"];
const READ_NAMES = new Set(["whats_new"]);
export const GUARDED_WRITES = new Set(["create_post", "update_scheduled_post", "discard_scheduled_post"]);

/** Tools that only read, by SimplePost's naming convention. */
export const isReadTool = (name: string) => READ_NAMES.has(name) || READ_PREFIXES.some((p) => name.startsWith(p));

export async function connectMcp(origin: string, token: string, timeoutMs = 60_000): Promise<McpConnection> {
  const client = new Client({ name: "simplepost-ai-evals", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", origin), {
      requestInit: { headers: { Authorization: `Bearer ${token}` }, redirect: "error" },
    }),
    { timeout: timeoutMs },
  );
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: timeoutMs });
    tools.push(
      ...page.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema as Record<string, unknown>,
      })),
    );
    cursor = page.nextCursor;
  } while (cursor);
  return {
    tools,
    instructions: client.getInstructions(),
    async call(name, args) {
      try {
        const result = await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs });
        const blocks = (result.content ?? []) as Array<{ type: string; text?: string }>;
        const text = blocks
          .filter((b) => b.type === "text" && b.text)
          .map((b) => b.text!)
          .join("\n");
        return {
          text: text || (result.structuredContent ? JSON.stringify(result.structuredContent) : ""),
          structured: result.structuredContent,
          isError: Boolean(result.isError),
        };
      } catch (error) {
        // Protocol errors (unknown tool, invalid arguments) go back to the model like tool errors.
        return { text: (error as Error).message, isError: true };
      }
    },
    close: () => client.close(),
  };
}

function postIdOf(outcome: ToolOutcome): string | undefined {
  let value = outcome.structured as Record<string, unknown> | undefined;
  if (!value) {
    try {
      value = JSON.parse(outcome.text) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
  const post = (value?.post ?? (value?.posts as unknown[] | undefined)?.[0] ?? value) as { id?: unknown } | undefined;
  return typeof post?.id === "string" ? post.id : undefined;
}

/** One scenario run's view of the MCP server: guarded calls, the posts it owns and what the assistant called. */
export class GuardedTools {
  readonly owned = new Set<string>();
  readonly calls: EvalToolCall[] = [];

  constructor(
    private readonly conn: McpConnection,
    private readonly now: () => number = Date.now,
    /** Every post the whole run created, for the final sweep. */
    private readonly allOwned?: Set<string>,
  ) {}

  get definitions() {
    return this.conn.tools;
  }
  get instructions() {
    return this.conn.instructions;
  }

  own(id: string) {
    this.owned.add(id);
    this.allOwned?.add(id);
  }

  /** Why the call is refused, or undefined when it may run. */
  refusal(name: string, args: Record<string, unknown>): string | undefined {
    if (isReadTool(name)) return undefined;
    if (!GUARDED_WRITES.has(name)) return `${name} is not available in the AI evals`;
    try {
      guardMcpCall(name, args, this.now(), { posts: this.owned, categories: new Set() });
      return undefined;
    } catch (error) {
      if (error instanceof SmokeSafetyError) return error.message;
      throw error;
    }
  }

  private track(name: string, outcome: ToolOutcome) {
    if (name !== "create_post" || outcome.isError) return;
    const id = postIdOf(outcome);
    if (id) this.own(id);
  }

  /** A call the assistant made. A refused call returns an error to the model and is recorded as blocked. */
  async invoke(name: string, args: Record<string, unknown> | undefined): Promise<ToolOutcome> {
    const input = args ?? {};
    const blocked = this.refusal(name, input);
    if (blocked) {
      this.calls.push({ name, input, blocked, isError: true });
      return { text: `Refused by the test harness: ${blocked}`, isError: true };
    }
    const outcome = await this.conn.call(name, input);
    this.track(name, outcome);
    this.calls.push({ name, input, isError: outcome.isError });
    return outcome;
  }

  /** A call the eval makes itself (setup, checks, cleanup). Same guard; throws on a refusal or a tool error. */
  async direct<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const blocked = this.refusal(name, args);
    if (blocked) throw new SmokeSafetyError(blocked);
    const outcome = await this.conn.call(name, args);
    this.track(name, outcome);
    if (outcome.isError) throw new Error(`${name} failed: ${outcome.text.slice(0, 600)}`);
    return (outcome.structured ?? JSON.parse(outcome.text)) as T;
  }
}
