import { getPlatformName } from "@/components/visual/platforms";
import type { FileInfo, Workspace } from "@/components/workspaces/types";
import type { PostingSlotScopeConfig } from "@/lib/posting-slots/client-scopes";

import { setApiHandler } from "./api-fetch";
import { callTool, hostFileUpload } from "./extensions/host";
import { widgetCopy } from "./widget-locale";

import type { WorkspaceData } from "./extensions/types";
import type { App } from "@modelcontextprotocol/ext-apps";

/**
 * Answers the web app's own `/api/...` requests with MCP tools, returning the same
 * JSON as the REST routes. Shared components and hooks therefore need no widget
 * variant. scripts/build-mcp-widgets.mjs reads the keys of `routes` and fails the
 * build when a component bundled into a widget calls an endpoint missing here and
 * from api-coverage.mjs.
 */
interface Connection {
  app: App;
  launch: () => WorkspaceData;
}
interface ApiRequest {
  id: string;
  query: URLSearchParams;
  /** The `workspace` query parameter, absent for Personal. */
  workspaceId?: string;
  init?: RequestInit;
}
type Route = (connection: Connection, request: ApiRequest) => Promise<unknown>;

const teamAccounts = new Map<string, Omit<Workspace["accounts"][number], "updatedAt">[]>();
/** The team workspace tool already returns its accounts, so the composer need not load them again. */
export function rememberTeamAccounts({ id, accounts }: Workspace) {
  // `updatedAt` only versions the web avatar proxy, which needs a session cookie.
  teamAccounts.set(
    id,
    accounts.map(({ updatedAt: _, ...account }) => ({ ...account, email: null, scope: null })),
  );
}

const uploadListeners = new Set<(workspaceId: string, file: FileInfo, url: string) => void>();
/** Files uploaded through the composer, with a local preview URL for each. */
export function onWorkspaceUpload(listener: (workspaceId: string, file: FileInfo, url: string) => void) {
  uploadListeners.add(listener);
  return () => void uploadListeners.delete(listener);
}

const optional = (value: string | null) => value || undefined;
const json = (init?: RequestInit) => JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;

const routes: Record<string, Route> = {
  "GET /api/v1/features": async ({ launch }) => ({ features: launch().features ?? [] }),

  // Slots are read in the saved timezone; the settings say so and can change it.
  "GET /api/v1/publishing-preferences": async ({ launch }) => launch().preferences,
  "PATCH /api/v1/publishing-preferences": ({ app }, { init }) =>
    callTool(app, "update_simplepost_settings", { set: json(init) }),

  "GET /api/billing/subscription": async ({ launch }) => {
    const { trial, hostedBilling } = launch();
    return { accessType: trial ? "trial" : null, trial: trial ?? null, selfHosted: !hostedBilling };
  },

  "GET /api/v1/accounts": async ({ app }, { workspaceId }) => {
    if (workspaceId) {
      if (!teamAccounts.has(workspaceId))
        rememberTeamAccounts(await callTool<Workspace>(app, "get_simplepost_team_workspace", { workspaceId }, "_meta"));
      return { accounts: teamAccounts.get(workspaceId)! };
    }
    const { accounts } = await callTool<Pick<WorkspaceData, "accounts">>(app, "list_accounts");
    return {
      accounts: accounts.map(({ accountId, ...account }) => ({
        ...account,
        id: accountId,
        email: null,
        platformAccountId: getPlatformName(account.platform),
        profilePicture: account.profilePicture ?? null,
        scope: account.scope ?? null,
      })),
    };
  },
  "GET /api/v1/accounts/:id/boards": ({ app }, { id, workspaceId }) =>
    callTool(app, "read_post_editor_options", { operation: { kind: "boards", accountId: id, workspaceId } }),
  "GET /api/v1/accounts/:id/tiktok/creator-info": ({ app }, { id, workspaceId }) =>
    callTool(app, "read_post_editor_options", { operation: { kind: "tiktok", accountId: id, workspaceId } }),
  "GET /api/v1/accounts/:id/instagram-search": async ({ app }, { id, query }) => {
    const { results, ...reason } = await callTool<{ results: unknown[] | null; reason?: string }>(
      app,
      "read_post_editor_options",
      {
        operation:
          query.get("kind") === "catalog"
            ? { kind: "instagram-catalogs", accountId: id }
            : {
                kind: "instagram-tags",
                accountId: id,
                search: query.get("kind"),
                query: query.get("q"),
                catalogId: query.get("catalogId") ?? undefined,
              },
      },
    );
    return results ? { results } : Response.json(reason, { status: reason.reason === "permission" ? 403 : 502 });
  },
  "POST /api/v1/accounts/:id/mention-candidates": ({ app }, { id, init }) =>
    callTool(app, "lookup_mention_candidates", { ...json(init), accountId: id }),

  "GET /api/v1/posting-slots": async ({ app }, { workspaceId }) => {
    const { scopes } = await callTool<{ scopes: PostingSlotScopeConfig[] }>(app, "get_posting_slots", { workspaceId });
    return { slots: scopes.find((scope) => !scope.accountId && !scope.categoryId)?.slots ?? [], scopes };
  },
  "PATCH /api/v1/posting-slots": ({ app }, { workspaceId, init }) =>
    callTool(app, "save_posting_slot_scopes", { ...json(init), workspaceId }),
  "GET /api/v1/posting-slots/next": ({ app }, { workspaceId, query }) =>
    callTool(app, "get_next_posting_slots", {
      workspaceId,
      accountIds: query.get("accountIds")?.split(",") ?? [],
      categoryId: optional(query.get("categoryId")),
      timeZone: optional(query.get("timeZone")),
      excludePostId: optional(query.get("excludePostId")),
      after: optional(query.get("after")),
      sharedTime: query.get("sharedTime") === "1" || undefined,
    }),

  "GET /api/v1/categories": ({ app }, { workspaceId }) => callTool(app, "list_post_categories", { workspaceId }),
  "POST /api/v1/categories": ({ app }, { workspaceId, init }) =>
    callTool(app, "create_post_category", { ...json(init), workspaceId }),
  "PATCH /api/v1/categories/:id": ({ app }, { id, init }) =>
    callTool(app, "update_post_category", { ...json(init), categoryId: id }),
  "DELETE /api/v1/categories/:id": ({ app }, { id }) => callTool(app, "delete_post_category", { categoryId: id }),

  "POST /api/v1/workspaces/:id/files": async ({ app }, { id, query, init }) => {
    const upload = hostFileUpload();
    const body = init?.body;
    if (!upload || !(body instanceof Blob)) throw new Error(widgetCopy(app)("Open in web app"));
    const file = body instanceof File ? body : new File([body], query.get("name") || "file", { type: body.type });
    const saved = await callTool<FileInfo>(app, "upload_workspace_file", {
      workspaceId: id,
      file: await upload(file),
      filename: file.name,
      mimeType: file.type || undefined,
    });
    const url = URL.createObjectURL(file);
    for (const listener of uploadListeners) listener(id, saved, url);
    return { ...saved, url };
  },
};

const compiled = Object.entries(routes).map(([key, route]) => {
  const [method, path] = key.split(" ");
  return { method, pattern: new RegExp(`^${path.replace(":id", "([^/]+)")}$`), route };
});

export function connectApi(app: App, launch: () => WorkspaceData) {
  const connection = { app, launch };
  const handler = async (method: string, url: URL, init?: RequestInit) => {
    for (const { method: expected, pattern, route } of compiled) {
      const match = expected === method && pattern.exec(url.pathname);
      if (!match) continue;
      try {
        const body = await route(connection, {
          id: decodeURIComponent(match[1] ?? ""),
          query: url.searchParams,
          workspaceId: optional(url.searchParams.get("workspace")),
          init,
        });
        return body instanceof Response ? body : Response.json(body);
      } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
      }
    }
    return Response.json({ error: `${method} ${url.pathname} is not available in this app.` }, { status: 404 });
  };
  setApiHandler(handler);
  return () => setApiHandler(null);
}
