import { callbackProvider } from "@/lib/mcp/callback-provider";

it.each<[string, string | null]>([
  ["https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT"],
  ["https://chatgpt.com/connector/oauth/callback_123-abc", "ChatGPT"],
  ["https://claude.ai/api/mcp/auth_callback", "Claude"],
  ["https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect", "Microsoft 365 Copilot"],
  ["https://vscode.dev/redirect", "Visual Studio Code"],
  ["https://claude.ai.example.org/api/mcp/auth_callback", null],
  ["https://docs.claude.ai/api/mcp/auth_callback", null],
  ["https://claude.ai:8443/api/mcp/auth_callback", null],
  ["http://claude.ai/api/mcp/auth_callback", null],
  ["https://chatgpt.com/connector/oauth/example/extra", null],
  ["https://chatgpt.com/other", null],
  ["https://example.org/?next=https://vscode.dev/redirect", null],
  ["https://vscode.dev/redirect?target=example", null],
  ["https://vscode.dev/redirect#extra", null],
  ["https://claude.ai@notes.example/api/mcp/auth_callback", null],
])("identifies the provider for %s", (redirect, provider) => {
  expect(callbackProvider(new URL(redirect))).toBe(provider);
});
