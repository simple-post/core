import type { EvalUsage } from "./report.js";
import type { McpTool, ToolOutcome } from "./tools.js";

/** What the assistant may call: SimplePost's tool list and the guarded way to call it. */
export interface ToolBox {
  definitions: McpTool[];
  invoke(name: string, args: Record<string, unknown> | undefined): Promise<ToolOutcome>;
}

/** What one assistant turn did, provider independent. Tool calls are recorded by the ToolBox. */
export interface AssistantTurn {
  text: string;
  usage?: EvalUsage;
  costUsd?: number;
  /** "refusal" and "tool_limit" fail the scenario. */
  stopReason?: string;
  /** Short human-readable log of the turn. */
  transcript: string;
}

export interface AssistantProvider {
  name: string;
  model: string;
  ask(prompt: string, tools: ToolBox, system: string): Promise<AssistantTurn>;
}

/** Tool-call round trips per prompt before the run is stopped. */
export const MAX_HOPS = 12;
/** Long tool results (post lists, schedules) are cut to this many characters before they go back to the model. */
export const MAX_RESULT_CHARS = 20_000;

export const clip = (text: string, max = 400) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** The MCP input schema as a plain JSON Schema object for either API. */
export function toolSchema(inputSchema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _ignored, ...schema } = inputSchema;
  return { ...schema, type: "object", properties: schema.properties ?? {} };
}
