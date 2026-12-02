import { z } from "zod";

import { mcpWorkspaceId } from "../workspace-scope";

export const lookupMentionCandidatesSchema = z.object({
  workspaceId: mcpWorkspaceId,
  accountId: z.string().min(1).max(128).describe("SimplePost connected account ID to pass to posting tools."),
  query: z.string().trim().min(1).max(300),
  mode: z.enum(["exact", "search"]).default("exact"),
});

export const lookupMentionCandidatesOutputSchema = z.object({
  candidates: z.array(z.object({ id: z.string(), name: z.string(), username: z.string().optional() })),
});
