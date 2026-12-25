// Injected by scripts/build-mcp-widgets.mjs in place of the global `fetch`, so the
// web app's own hooks run unchanged inside the MCP App. A sandboxed widget has no
// session cookie: its `/api/...` requests are answered by MCP tools instead.
type ApiHandler = (method: string, url: URL, init: RequestInit | undefined) => Promise<Response>;

let handler: ApiHandler | null = null;

export function setApiHandler(next: ApiHandler | null) {
  handler = next;
}

export async function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (typeof input !== "string" || !input.startsWith("/api/")) return globalThis.fetch(input, init);
  if (!handler) throw new Error("SimplePost is not connected.");
  return handler((init?.method ?? "GET").toUpperCase(), new URL(input, "https://widget.invalid"), init);
}
