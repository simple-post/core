import { z } from "zod";

import { getAppBaseUrl } from "@/lib/mcp/config";
import { registerMeasuredTool } from "@/lib/mcp/registration";

import { currentConnection, pilotAccount } from "./connection";
import { browseLibrary, importAsset, libraryQuery } from "./library";
import { checkKeyAccess } from "./local";

import type { McpServer } from "@modelcontextprotocol/server";
export function registerPartnerTools(server: McpServer, ctx: { userId: string }) {
  const wrap = async (fn: () => Promise<unknown>) => {
    try {
      await pilotAccount(ctx.userId);
      await checkKeyAccess(ctx.userId);
      return { content: [{ type: "text" as const, text: JSON.stringify(await fn()) }] };
    } catch {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: "Simple Photo is unavailable. Check your connection at " + getAppBaseUrl() + "/partner-connection.",
          },
        ],
      };
    }
  };
  registerMeasuredTool(
    ctx,
    server,
    "simple_photo_connection",
    {
      title: "Connect Simple Photo",
      description: "Show the account connection and browser link for approving or disconnecting Simple Photo.",
      _meta: { securitySchemes: [{ type: "oauth2", scopes: ["posts:write"] }] },
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      wrap(async () => {
        const row = await currentConnection(ctx.userId);
        return {
          connected: row?.phase === "active" && !!row.issuedKey && !row.issuedKey.revokedAt,
          url: getAppBaseUrl() + "/partner-connection",
        };
      }),
  );
  registerMeasuredTool(
    ctx,
    server,
    "browse_simple_photo",
    {
      title: "Browse Simple Photo",
      description: "Browse the connected Simple Photo account's owned galleries, photos and videos.",
      _meta: { securitySchemes: [{ type: "oauth2", scopes: ["posts:write"] }] },
      inputSchema: { kind: z.enum(["assets", "galleries"]), ...libraryQuery.shape },
      annotations: { readOnlyHint: true },
    },
    ({ kind, ...query }) => wrap(() => browseLibrary(ctx.userId, kind, query)),
  );
  registerMeasuredTool(
    ctx,
    server,
    "import_simple_photo",
    {
      title: "Import Simple Photo media",
      description: "Copy a selected photo or video to SimplePost storage and return media for post creation.",
      _meta: { securitySchemes: [{ type: "oauth2", scopes: ["posts:write"] }] },
      inputSchema: { id: z.string().min(1).max(128) },
      annotations: { readOnlyHint: false },
    },
    ({ id }) => wrap(() => importAsset(ctx.userId, id)),
  );
}
