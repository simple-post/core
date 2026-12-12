import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";

import { registerTools } from "@/lib/mcp/server";

jest.mock("@modelcontextprotocol/ext-apps/server", () => ({ registerAppTool: jest.fn() }));
jest.mock("@/lib/mcp/ui/resources", () => ({ registerMcpUiResources: jest.fn() }));
function registration(scope: string) {
  jest.mocked(registerAppTool).mockClear();
  registerTools(new McpServer({ name: "test-handoff", version: "1" }), { userId: "user", scope });
  return jest.mocked(registerAppTool).mock.calls.find(([, name]) => name === "prepare_google_business");
}
it("only exposes Google handoff with OAuth configured and an appropriate grant", () => {
  delete process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID;
  expect(registration("posts:write")).toBeUndefined();
  process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID = "test-client";
  try {
    expect(registration("accounts:read")).toBeUndefined();
    expect(registration("posts:write")?.[2]).toMatchObject({
      annotations: { readOnlyHint: true, openWorldHint: false },
    });
  } finally {
    delete process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID;
  }
});
