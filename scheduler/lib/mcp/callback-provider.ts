// Documented provider-operated OAuth destinations, used only for consent copy.
const providerByCallback = new Map([
  // https://developers.openai.com/plugins/build/auth#redirect-url
  ["https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT"],
  // https://support.claude.com/en/articles/11175166
  ["https://claude.ai/api/mcp/auth_callback", "Claude"],
  // https://learn.microsoft.com/en-us/microsoft-365-copilot/extensibility/plugin-mcp-apps
  ["https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect", "Microsoft 365 Copilot"],
  ["https://vscode.dev/redirect", "Visual Studio Code"],
]);

export function callbackProvider(redirect: URL): string | null {
  // ChatGPT also issues a callback with a single connector-specific ID.
  if (/^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(redirect.href)) return "ChatGPT";
  return providerByCallback.get(redirect.href) ?? null;
}
