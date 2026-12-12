// Use the same bounded labels before transmission and again at ingestion.
// Never record arbitrary path segments (including invite and account IDs).
const pages = new Set([
  "/",
  "/accounts",
  "/analytics",
  "/api-keys",
  "/billing",
  "/billing/plans",
  "/cli/authorize",
  "/deletion",
  "/feed",
  "/import",
  "/inbox",
  "/integrations",
  "/mcp-docs",
  "/oauth/authorize",
  "/partner-connection",
  "/privacy",
  "/schedule",
  "/settings",
  "/subscribe",
  "/terms",
  "/workspace-invitation",
  "/workspaces",
  "/workspaces/settings",
]);
const sections = new Set(["accounts", "admin", "invite", "posts", "schedule"]);

export function browserPagePath(pathname: string): string {
  const path = pathname.replace(/\/$/, "") || "/";
  if (pages.has(path)) return path;
  const section = path.split("/")[1];
  return sections.has(section) ? `/${section}` : "/other";
}
