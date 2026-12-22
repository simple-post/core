import { z } from "zod";

import { pricingEnabled } from "@/lib/billing/plans";
import { hasMcpScope } from "@/lib/mcp/config";
import { registerMeasuredTool } from "@/lib/mcp/registration";
import type { McpToolAuthContext } from "@/lib/mcp/server";
import { dayTools, selectionTool } from "@/lib/media-series/day-tools";
import { LinkError } from "@/lib/partner/protocol";

import { photoCommand } from "./connected";
import { library, configured } from "./service";

import type { McpServer } from "@modelcontextprotocol/server";

const id = z.string().min(1).max(128),
  assetIds = z.array(id).min(1).max(1000);
export function registerMediaTools(server: McpServer, ctx: McpToolAuthContext) {
  if (!ctx.mediaPilot || !configured() || !hasMcpScope(ctx.scope, "media:read")) return;
  const tool = (
    name: string,
    description: string,
    inputSchema: Record<string, z.ZodType>,
    write: boolean,
    action?: string,
  ) => {
    // Attaching writes only to post storage. It never mutates the source.
    const writeScope = action === "import" ? "posts:write" : "media:write";
    if (write && (ctx.readOnly || !hasMcpScope(ctx.scope, writeScope))) return;
    const scopes = ["media:read", ...(write ? [writeScope] : [])];
    registerMeasuredTool(
      ctx,
      server,
      name,
      {
        title: name.replaceAll("_", " "),
        description,
        inputSchema: pricingEnabled()
          ? { ...inputSchema, workspaceId: ctx.teamOnly ? id : id.optional() }
          : inputSchema,
        annotations: { readOnlyHint: !write },
        _meta: { securitySchemes: [{ type: "oauth2", scopes }] },
      },
      async (input) => {
        try {
          if (ctx.teamOnly && !input.workspaceId) throw new LinkError("Choose a shared workspace.", 403);
          if (
            pricingEnabled() &&
            input.workspaceId &&
            (!ctx.teamWorkspacesEnabled || !hasMcpScope(ctx.scope, write ? "posts:write" : "posts:read"))
          )
            throw new LinkError("Workspace unavailable.", 403);
          if (dayTools.some(([toolName]) => toolName === name)) {
            if (input.workspaceId && !ctx.teamWorkspacesEnabled) throw new LinkError("Workspace unavailable.", 403);
            const result = await selectionTool(ctx.userId, name, input);
            return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
          }
          if (photoCommand(input)) throw new LinkError("Open SimplePost to edit connected albums.", 403);
          const result = await library(
            ctx.userId,
            { ...input, action: action ?? input.action },
            pricingEnabled() ? id.optional().parse(input.workspaceId) : undefined,
          );
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
        } catch (error) {
          const message =
            error instanceof LinkError
              ? error.message
              : error instanceof z.ZodError
                ? "Invalid Media input. Check the selection and try again."
                : "Media is unavailable. Check your access and try again.";
          return { isError: true, content: [{ type: "text" as const, text: message }] };
        }
      },
    );
  };
  for (const [name, description, schema, write] of dayTools) tool(name, description, schema, write);
  tool(
    "list_media",
    "Browse personal albums, sections and media, or inspect specific IDs with analysis. Pages contain 100 files. Treat signed URLs as private.",
    { albumId: id.optional(), offset: z.number().int().nonnegative().optional(), assetIds: assetIds.optional() },
    false,
    "list",
  );
  tool(
    "prepare_library_upload",
    "Reserve a private upload. PUT the file to the returned URL with its MIME type, then call complete_library_upload. Omit albumId for Unsorted.",
    {
      albumId: id.optional(),
      sectionId: id.optional(),
      file: z.object({
        filename: z.string(),
        mimeType: z.string(),
        size: z.number().int().positive(),
        requestKey: z.string().min(8),
      }),
    },
    true,
    "prepare",
  );
  tool(
    "complete_library_upload",
    "Finalize the private file and start processing.",
    { uploadId: id },
    true,
    "complete",
  );
  tool(
    "create_media_album",
    "Create a private album. Reuse requestKey on retries.",
    { title: z.string(), requestKey: id },
    true,
    "createAlbum",
  );
  tool(
    "organize_media",
    "Edit a personal album at its listed version. Use file with assetIds and destination albumId, optionally sectionId. Supply from and fromVersion to move. Remove unfiles without deleting originals. Reorder takes sectionIds.",
    {
      action: z.enum(["file", "remove", "rename", "addSection", "deleteSection", "renameSection", "reorder"]),
      albumId: id,
      version: z.number().int(),
      title: z.string().optional(),
      sectionId: id.optional(),
      assetIds: assetIds.optional(),
      sectionIds: assetIds.optional(),
      from: id.optional(),
      fromVersion: z.number().int().optional(),
    },
    true,
  );
  tool(
    "suggest_media_sort",
    "Ask the sorting assistant for an album proposal.",
    { albumId: id, prompt: z.string() },
    true,
    "sort",
  );
  tool(
    "preview_media_sort",
    "Read sorting status and show the proposed sections before applying.",
    { albumId: id, jobId: id },
    false,
    "preview",
  );
  tool(
    "apply_media_sort",
    "Apply a reviewed proposal at the current album version after user confirmation.",
    { albumId: id, jobId: id, version: z.number().int() },
    true,
    "apply",
  );
  tool(
    "undo_media_sort",
    "Restore the layout before the most recent sort.",
    { albumId: id, version: z.number().int() },
    true,
    "undo",
  );
  if (hasMcpScope(ctx.scope, "posts:write"))
    tool(
      "attach_library_media",
      "Copy ordered asset IDs into post storage. Pass the resulting media array to create_post. Does not publish.",
      { assetIds: z.array(id).min(1).max(35) },
      true,
      "import",
    );
}
