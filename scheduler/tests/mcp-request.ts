import { NextRequest } from "next/server";

import { POST } from "@/app/mcp/route";

jest.mock("@modelcontextprotocol/ext-apps/server", () => ({
  RESOURCE_MIME_TYPE: "text/html;profile=mcp-app",
  registerAppResource: (
    server: { registerResource: (...args: unknown[]) => unknown },
    name: string,
    uri: string,
    config: Record<string, unknown>,
    callback: (...args: unknown[]) => unknown,
  ) => server.registerResource(name, uri, config, callback),
  registerAppTool: (
    server: { registerTool: (...args: unknown[]) => unknown },
    name: string,
    config: Record<string, unknown>,
    callback: (...args: unknown[]) => unknown,
  ) => server.registerTool(name, config, callback),
}));

export { POST } from "@/app/mcp/route";

export function modernRequest(
  method: string,
  params: Record<string, unknown> = {},
  token = "test-secret",
): NextRequest {
  return new NextRequest("https://app.simplepost.social/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "mcp-method": method,
      ...(typeof params.name === "string" && { "mcp-name": params.name }),
      "mcp-protocol-version": "2026-07-28",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

export async function callTool(name: string, args: Record<string, unknown>, token?: string) {
  const response = await POST(modernRequest("tools/call", { name, arguments: args }, token));
  const payload = await response.json();
  expect(payload).toHaveProperty("result");
  return payload.result;
}
