/**
 * Helpers for the MCP access-matrix and output-schema suites: raw tool calls
 * that keep protocol errors, outcome classification for MCP and REST, and a
 * network guard.
 */
import Ajv, { type ErrorObject } from "ajv";

import { prisma } from "@/lib/prisma";
import { modernRequest, POST as mcpRoute } from "@/tests/mcp-request";

import type { Feature } from "@prisma/client";

export const ALL_FEATURES: Feature[] = [
  "BIGBANG",
  "INSTAGRAM_ADVANCED",
  "ENGAGEMENT_ADVANCED",
  "PLUGIN_EXTENSIONS",
  "FEED",
  "SOCIAL_INBOX",
  "TEAM_WORKSPACES",
  "POST_ANALYTICS",
  "VIDEO_EDITOR",
  "IMAGE_FITTING",
  "MEDIA",
];

export const MEDIA_SCOPES = "media:read media:write";

export type Outcome =
  | "ok"
  | "scope_error"
  | "read_only_error"
  | "billing_error"
  | "feature_error"
  | "forbidden"
  | "not_found"
  | "validation_error"
  | `other:${string}`;

export type RawToolResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
  _meta?: Record<string, unknown>;
};

/** Calls a tool and returns either the tool result or the JSON-RPC error. */
export async function rawToolCall(
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ result?: RawToolResult; rpcError?: { code: number; message: string } }> {
  const response = await mcpRoute(modernRequest("tools/call", { name, arguments: args }, token));
  // Re-parse from text so results are plain objects of this realm and Jest can diff them.
  const payload = JSON.parse(await response.text());
  if (payload.result) return { result: payload.result };
  return { rpcError: payload.error ?? { code: response.status, message: JSON.stringify(payload) } };
}

/** Lists tools with their full descriptors, or returns the HTTP status when the route refuses the token. */
export type ListedTool = {
  name: string;
  inputSchema: Record<string, unknown> & { properties?: Record<string, unknown> };
  outputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
};

export async function listToolsOrStatus(token: string): Promise<{ tools?: ListedTool[]; status: number }> {
  const response = await mcpRoute(modernRequest("tools/list", {}, token));
  if (response.status !== 200) return { status: response.status };
  const payload = JSON.parse(await response.text());
  return { tools: payload.result.tools, status: 200 };
}

export function resultText(result: RawToolResult) {
  return (result.content ?? []).map((part) => part.text ?? "").join("\n");
}

const VALIDATION_CODES = new Set(["BAD_REQUEST", "VALIDATION_ERROR", "MEDIA_SOURCE_REQUIRED", "CONFLICT"]);

/** Maps a tool call to one access outcome. Scope and feature checks are recognised by their messages. */
export function classify(call: Awaited<ReturnType<typeof rawToolCall>>): Outcome {
  if (call.rpcError) return call.rpcError.code === -32_602 ? "validation_error" : `other:rpc ${call.rpcError.code}`;
  const result = call.result!;
  if (!result.isError) return "ok";
  const text = resultText(result);
  const code = (result._meta?.["simplepost/error"] as { code?: string } | undefined)?.code ?? "";
  if (/missing OAuth scope|approve the required access|grant access to Media/.test(text)) return "scope_error";
  if (/Your trial has ended|trial ended/i.test(text)) return "read_only_error";
  if (code === "PAYMENT_REQUIRED") return "billing_error";
  if (/is not enabled for this account|currently unavailable/.test(text)) return "feature_error";
  // update_scheduled_post and discard_scheduled_post report a missing post as MCP_TOOL_FAILED.
  if (code === "NOT_FOUND" || /Couldn't find that post/.test(text)) return "not_found";
  if (code === "FORBIDDEN") return "forbidden";
  if (VALIDATION_CODES.has(code) || /^(Input validation error|MCP error -32602)/.test(text)) return "validation_error";
  return `other:${code || text.slice(0, 80)}`;
}

/** Maps a REST response to the same outcome vocabulary. */
export function classifyRest(response: { status: number; body: unknown }): Outcome {
  const text = JSON.stringify(response.body ?? "");
  if (response.status >= 200 && response.status < 300) return "ok";
  if (response.status === 402) return "billing_error";
  if (response.status === 403 && /connected app does not have permission/.test(text)) return "scope_error";
  if (response.status === 403 && /is not enabled for this account|not enabled/.test(text)) return "feature_error";
  if (response.status === 403) return "forbidden";
  if (response.status === 404) return "not_found";
  if (response.status === 400 || response.status === 422) return "validation_error";
  return `other:${response.status}`;
}

/** Every outbound HTTP request through fetch fails, so a missed mock cannot reach a provider. */
export function blockNetwork() {
  return jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Network access is disabled in integration tests"));
}

/** Requires REST scope enforcement for a token, as for Personal Muse grants. */
export async function enforceRestScopes(userId: string) {
  await prisma.mcpAccessToken.updateMany({ where: { userId }, data: { enforceRestScopes: true } });
}

/** A Personal posting slot every day, so next-slot lookups have a free slot. */
export async function seedDailySlot(userId: string) {
  await prisma.postingSlot.create({ data: { userId, time: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] } });
}

/** A team workspace created by `ownerId` with `memberId` as an Admin member. */
export async function createTeamWorkspace(id: string, ownerId: string, memberId: string) {
  await prisma.teamWorkspace.create({
    data: {
      id,
      name: id,
      icon: "T",
      description: "",
      creatorId: ownerId,
      members: {
        create: [
          { userId: ownerId, role: "Admin", approver: true },
          { userId: memberId, role: "Admin", approver: true },
        ],
      },
      states: {
        create: [
          { kind: "draft", name: "Draft", position: 0 },
          { kind: "review", name: "In review", position: 1000 },
          { kind: "approved", name: "Approved", position: 1001 },
        ],
      },
    },
  });
  return id;
}

// ---------------------------------------------------------------------------
// Strict output-schema validation
// ---------------------------------------------------------------------------

type JsonSchema = Record<string, unknown>;

/**
 * Closes every object schema that declares properties but leaves `additionalProperties` open, so
 * undeclared fields fail even where the declared schema would accept them. Records (an explicit
 * `additionalProperties` schema) keep their free keys.
 */
export function closeSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map((child) => closeSchema(child));
  if (!node || typeof node !== "object") return node;
  const result: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "$schema") continue;
    // `properties` maps names to schemas: close the schemas, never treat the map as a schema.
    result[key] =
      key === "properties" || key === "$defs"
        ? Object.fromEntries(Object.entries(value as JsonSchema).map(([name, child]) => [name, closeSchema(child)]))
        : closeSchema(value);
  }
  if (result.properties && (result.additionalProperties === undefined || result.additionalProperties === true))
    result.additionalProperties = false;
  return result;
}

/**
 * Validates data against a tool's output schema. Uses the hoisted ajv 6 (draft-07): the zod schemas
 * are tagged 2020-12 but use no 2020-only keywords, and `$ref`s into `$defs` resolve as JSON pointers.
 */
export function strictSchemaErrors(schema: JsonSchema, data: unknown): string[] {
  const ajv = new Ajv({ allErrors: true, format: "full", unknownFormats: "ignore" });
  const validate = ajv.compile(closeSchema(schema) as JsonSchema);
  if (validate(data)) return [];
  const errors = (validate.errors ?? []) as (ErrorObject & { params: { additionalProperty?: string } })[];
  return [
    ...new Set(
      errors.map(
        (error) =>
          `${error.dataPath || "/"} ${error.message}${error.params.additionalProperty ? `: ${error.params.additionalProperty}` : ""}`,
      ),
    ),
  ];
}
