import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Endpoints that shared code mentions but a widget never requests, with the reason.
 * Add one here only when the widget cannot reach the call. Otherwise add a route to
 * mcp-ui/api-bridge.ts.
 */
export const WEB_ONLY_ENDPOINTS = {
  "/api/connect/instagram": "A link, opened by the host in the user's browser",
  "/api/v1/workspaces/:id/files/:id": "A download link, opened by the host in the user's browser",
  "/api/v1/accounts/:id/avatar": "Only used for accounts with updatedAt, which the bridge removes",
  "/api/social/meta":
    "InboxTransport hides PageComments, CommentTools and InboxMonitors, including Instagram profile search.",
  "/api/v1/social": "SocialInbox reads InboxTransport, which calls the inbox tools",
  "/api/v1/social/monitors": "SocialInbox leaves monitors out when it reads through InboxTransport",
  "/api/v1/upload": "The widget passes storeFile, which uploads through the host",
  "/api/v1/upload/presign": "The widget passes storeFile, which uploads through the host",
  "/api/v1/validation": "Personal editor sessions validate with validate_post_editor_session",
  "/api/v1/media/pdf": "Fallback for saved PDFs. Without it the preview shows the file instead of its pages",
  "/api/partner-link/library": "Needs PartnerUserContext, which the widget does not provide",
  "/api/partner-link/manage": "Needs PartnerUserContext, which the widget does not provide",
  "/api/v1/video/": "AI voiceover, which the video editor hides when its access check fails",
  "/api/internal/preview": "Landing-page preview import, which only the web composer renders",
  "/api/internal/client-errors": "Best-effort error reporting, which ignores failures",
};

/** Reduces `/api/x/${id}/y?z=1` to `/api/x/:id/y`. */
function normalize(endpoint) {
  return endpoint
    .replaceAll(/\/\$\{[^}]*\}(?=\/|$|\?|\$)/g, "/:id")
    .replaceAll(/\$\{[^}]*\}/g, "")
    .replace(/\?.*$/, "");
}

export function apiEndpoints(source) {
  return [...source.matchAll(/["'`](\/api\/[^"'`\s]*)["'`]/g)].map((match) => normalize(match[1]));
}

/** Fails when code bundled into a widget calls a web endpoint nobody decided how to handle. */
export async function checkApiCoverage(root, inputs) {
  const bridge = await readFile(path.join(root, "mcp-ui/api-bridge.ts"), "utf8");
  const bridged = new Set([...bridge.matchAll(/^ {2}"[A-Z]+ (\/api\/[^"]+)":/gm)].map((match) => match[1]));
  if (bridged.size === 0) throw new Error("No routes found in mcp-ui/api-bridge.ts");
  const missing = [];
  await Promise.all(
    inputs
      .filter((input) => /^(?:components|features|hooks|lib)\/.*\.tsx?$/.test(input))
      .map(async (input) => {
        const source = await readFile(path.join(root, input), "utf8");
        for (const endpoint of apiEndpoints(source))
          if (!bridged.has(endpoint) && !Object.hasOwn(WEB_ONLY_ENDPOINTS, endpoint))
            missing.push(`${endpoint} (${input})`);
      }),
  );
  if (missing.length > 0)
    throw new Error(
      `The MCP App bundles code that calls endpoints it cannot answer:\n${[...new Set(missing)].sort().join("\n")}\n` +
        "Add a route to mcp-ui/api-bridge.ts, or list it with a reason in scripts/mcp-api-coverage.mjs.",
    );
}
