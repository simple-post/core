import { z } from "zod";

import { schemaDisplay, schemaErrorMap } from "./schema-display";

import type { SourceCopy } from "./source-copy";
import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";

function displayToolSchema(json: Record<string, unknown>, copy: SourceCopy, hidden?: ReadonlySet<string>) {
  // Zod can emit a named root schema as a reference. Tool clients still expect
  // a top-level object shape, with definitions available for nested references.
  const { $ref, $defs, ...outer } = json;
  const prefix = "#/$defs/";
  if (typeof $ref === "string" && $ref.startsWith(prefix) && $defs && typeof $defs === "object") {
    const key = $ref.slice(prefix.length).replaceAll("~1", "/").replaceAll("~0", "~");
    const definition = Object.hasOwn($defs, key) ? ($defs as Record<string, unknown>)[key] : undefined;
    if (definition && typeof definition === "object") {
      return schemaDisplay({ ...definition, ...outer, $defs }, copy, hidden);
    }
  }
  return schemaDisplay(json, copy, hidden);
}

/**
 * Clients keep a tool's output schema and check later results against it. Leave
 * objects open, so a field added in a release does not fail for them.
 */
function openObjects(json: Record<string, unknown>) {
  return JSON.parse(
    JSON.stringify(json, (key, value) => (key === "additionalProperties" && value === false ? undefined : value)),
  ) as Record<string, unknown>;
}

/** Preserve the original validators and transforms; translate only their human presentation. */
export function localizeStandardSchema(
  schema: StandardSchemaWithJSON,
  copy: SourceCopy,
  hidden?: ReadonlySet<string>,
): StandardSchemaWithJSON {
  const standard = schema["~standard"];
  return {
    "~standard": {
      ...standard,
      jsonSchema: {
        input: (options) => displayToolSchema(standard.jsonSchema.input(options), copy, hidden),
        output: (options) => displayToolSchema(openObjects(standard.jsonSchema.output(options)), copy, hidden),
      },
      validate: async (value, options) => {
        // Installed Zod exposes per-parse error maps; do not mutate its global configuration.
        if (schema instanceof z.ZodType) {
          const result = await schema.safeParseAsync(value, { error: schemaErrorMap(copy) });
          return result.success
            ? { value: result.data }
            : {
                issues: result.error.issues.map((issue) => ({ ...issue, message: copy(issue.message) })),
              };
        }
        const result = await standard.validate(value, options);
        return result.issues
          ? { issues: result.issues.map((issue) => ({ ...issue, message: copy(issue.message) })) }
          : result;
      },
    },
  };
}
