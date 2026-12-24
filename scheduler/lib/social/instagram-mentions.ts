import { z } from "zod";

import { receiveInstagramMention } from "@/lib/social/activity";

const id = z.string().regex(/^\d{1,32}$/u);
const envelopeSchema = z.object({
  object: z.literal("instagram"),
  entry: z.array(z.object({ id, changes: z.array(z.unknown()) }).catch({ id: "", changes: [] })),
});
const mentionSchema = z.object({
  field: z.literal("mentions"),
  value: z.object({ media_id: id, comment_id: id.optional() }),
});

/** Mentions arrive through the linked Page, so pass only payloads signed by the Facebook app. */
export async function receiveInstagramMentions(payload: unknown) {
  const envelope = envelopeSchema.safeParse(payload);
  if (!envelope.success) return;
  for (const entry of envelope.data.entry)
    for (const change of entry.changes) {
      const mention = mentionSchema.safeParse(change);
      if (!mention.success) continue;
      const { media_id: mediaId, comment_id: commentId } = mention.data.value;
      await receiveInstagramMention(entry.id, mediaId, commentId);
    }
}
