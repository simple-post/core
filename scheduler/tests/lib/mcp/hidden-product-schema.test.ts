import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";

import { registerMeasuredTool } from "@/lib/mcp/registration";

import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";

jest.mock("@modelcontextprotocol/ext-apps/server", () => ({ registerAppTool: jest.fn() }));

const fields = z.object({
  content: z.array(z.object({ productTags: z.array(z.string()).optional(), locationId: z.string() })),
});

function register(instagramAdvanced: boolean) {
  registerMeasuredTool(
    { userId: "user", instagramAdvanced },
    { registerTool: jest.fn() },
    "fixture_tool",
    { inputSchema: fields, outputSchema: fields, _meta: {} },
    jest.fn() as never,
  );
  const config = jest.mocked(registerAppTool).mock.lastCall![2] as unknown as Record<
    "inputSchema" | "outputSchema",
    StandardSchemaWithJSON
  >;
  const json = (schema: StandardSchemaWithJSON) =>
    JSON.stringify(schema["~standard"].jsonSchema.input({ target: "draft-2020-12" }));
  return { input: json(config.inputSchema), output: json(config.outputSchema), schema: config.inputSchema };
}

it("advertises product tags as an input only with advanced Instagram access", () => {
  expect(register(true).input).toContain("productTags");
  const { input, output } = register(false);
  expect(input).not.toContain("productTags");
  expect(input).toContain("locationId");
  expect(output).toContain("productTags");
});

it("keeps saved product tags when an update sends them back", async () => {
  const value = { content: [{ productTags: ["123"], locationId: "1" }] };
  await expect(register(false).schema["~standard"].validate(value)).resolves.toEqual({ value });
});

it("lets clients that keep an output schema accept fields added later", () => {
  registerMeasuredTool(
    { userId: "user" },
    { registerTool: jest.fn() },
    "fixture_tool",
    { inputSchema: fields, outputSchema: fields, _meta: {} },
    jest.fn() as never,
  );
  const { outputSchema } = jest.mocked(registerAppTool).mock.lastCall![2] as unknown as Record<
    "outputSchema",
    StandardSchemaWithJSON
  >;
  const json = outputSchema["~standard"].jsonSchema.output({ target: "draft-2020-12" });
  expect(json).toMatchObject({ type: "object", required: ["content"] });
  expect(JSON.stringify(json)).not.toContain("additionalProperties");
});
