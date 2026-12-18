import {
  AccountOptionsMapSchema,
  AccountOverridesMapSchema,
  MAX_THREAD_SEGMENTS,
  MediaFileSchema,
  RepostSettingsSchema,
  ThreadSchema,
} from "@simple-post/sdk";
import { z } from "zod";

import { timeZoneSchema } from "@/lib/preferences/publishing";

const standardMediaFileSchema = MediaFileSchema.omit({ title: true }).extend({
  type: z.enum(["image", "video"]),
});
export const standardThreadSchema = z
  .array(z.object({ message: z.string().default(""), media: z.array(standardMediaFileSchema).optional() }))
  .max(MAX_THREAD_SEGMENTS);
const standardAccountOverridesSchema = z.record(
  z.string(),
  z.object({
    message: z.string().optional(),
    media: z.array(standardMediaFileSchema).optional(),
    thread: standardThreadSchema.optional(),
  }),
);

// Full SDK content preserves attached media and options. Publishing state is never scratch data.
export const editorContentSchema = z
  .object({
    message: z.string().max(100_000),
    accountIds: z.array(z.string().min(1)).max(50),
    media: z.array(MediaFileSchema).max(50).default([]),
    thread: ThreadSchema.default([]),
    accountOverrides: AccountOverridesMapSchema.default({}),
    accountOptions: AccountOptionsMapSchema.default({}),
    quotePostId: z.string().min(1).nullable().default(null),
    repost: RepostSettingsSchema.optional(),
    plannedSchedule: z
      .object({
        localTime: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)]),
        timeZone: timeZoneSchema,
      })
      .optional(),
  })
  .strict();

const standardEditorContentSchema = z
  .object({
    message: z.string().max(100_000),
    accountIds: z.array(z.string().min(1)).max(50),
    media: z.array(standardMediaFileSchema).max(50).default([]),
    thread: standardThreadSchema.default([]),
    accountOverrides: standardAccountOverridesSchema.default({}),
    accountOptions: AccountOptionsMapSchema.default({}),
    quotePostId: z.string().min(1).nullable().default(null),
    repost: RepostSettingsSchema.optional(),
    plannedSchedule: z
      .object({
        localTime: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)]),
        timeZone: timeZoneSchema,
      })
      .optional(),
  })
  .strict();

export type EditorContent = z.infer<typeof editorContentSchema>;
export const editorPatchSchema = editorContentSchema.partial().strict();
const standardEditorPatchSchema = standardEditorContentSchema.partial().strict();
export const sessionVersionSchema = z.object({
  sessionId: z.string().uuid(),
  expectedRevision: z.number().int().nonnegative(),
});
export const sessionUpdateSchema = sessionVersionSchema.extend({ content: editorContentSchema });
const standardSessionUpdateSchema = sessionVersionSchema.extend({ content: standardEditorContentSchema });
export const sessionValidationSchema = sessionVersionSchema.extend({
  mediaPreflight: z.boolean().optional(),
  imageFit: z.enum(["crop", "blur"]).optional(),
  imageSource: editorContentSchema
    .pick({ media: true, accountOptions: true, accountOverrides: true, thread: true })
    .optional(),
});
const standardSessionValidationSchema = sessionVersionSchema.extend({
  mediaPreflight: z.boolean().optional(),
  imageFit: z.enum(["crop", "blur"]).optional(),
  imageSource: standardEditorContentSchema
    .pick({ media: true, accountOptions: true, accountOverrides: true, thread: true })
    .optional(),
});

export const proposalSchema = sessionVersionSchema.extend({
  patch: editorPatchSchema,
  explanation: z.string().max(2000),
});
const standardProposalSchema = sessionVersionSchema.extend({
  patch: standardEditorPatchSchema,
  explanation: z.string().max(2000),
});

export function getExtensionEditorSchemas(includeDocuments = false) {
  return {
    sessionUpdateSchema: (includeDocuments
      ? sessionUpdateSchema
      : standardSessionUpdateSchema) as typeof sessionUpdateSchema,
    sessionValidationSchema: (includeDocuments
      ? sessionValidationSchema
      : standardSessionValidationSchema) as typeof sessionValidationSchema,
    proposalSchema: (includeDocuments ? proposalSchema : standardProposalSchema) as typeof proposalSchema,
  };
}

export const sessionCommitSchema = sessionVersionSchema.extend({
  mode: z.enum(["draft", "schedule", "now"]),
  scheduledFor: z.iso.datetime({ offset: true }).optional(),
  scheduledLocal: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    .optional(),
  timeZone: z.string().max(100).optional(),
  imageFit: z.enum(["crop", "blur"]).optional(),
});
