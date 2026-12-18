import { z } from "zod";

import { batchSchema } from "./plan";
// Server-only receipts. Never take a post ID or edit token from a browser or MCP client.
const receipts = z.array(
  z.object({
    day: z.int(),
    postId: z.string(),
    stamp: z.string(),
    action: z.enum(["schedule", "draft", "review"]),
    accounts: z.array(z.string()),
    row: batchSchema,
  }),
);
export type Receipt = z.infer<typeof receipts>[number];
export function delivered(config: unknown) {
  return z.object({ sent: receipts.default([]) }).parse(config).sent;
}
