import {
  ImageFitSchema,
  AccountOptionsMapSchema,
  AccountOverridesMapSchema,
  AccountIdsSchema,
  FirstCommentSettingsSchema,
  MediaFileSchema,
  RepostSettingsSchema,
  ThreadSchema,
  createPostSchema as sdkCreatePostSchema,
  validationRequestSchema as sdkValidationRequestSchema,
} from "@simple-post/sdk";
import { z } from "zod";

import { LinkUtmSchema } from "@/lib/link-utm/schema";

// Schemas shared with the @simple-post/server HTTP API live in @simple-post/sdk.
// Scheduler-specific schemas (e.g. updatePostSchema) stay here.
export const validationRequestSchema = sdkValidationRequestSchema.extend({
  utm: LinkUtmSchema.nullish(),
});
export type ValidationRequestInput = z.infer<typeof validationRequestSchema>;

export const postingModeSchema = z.enum(["now", "schedule", "draft"]);

const repeatDates = z.array(z.iso.datetime()).min(1).max(51).optional();

export const createPostSchema = sdkCreatePostSchema.extend({
  postingMode: postingModeSchema.default("schedule"),
  scheduledFor: z.iso.datetime().optional(),
  repeatDates,
  quotePostId: z.string().min(1).optional(),
  recycledFromId: z.string().min(1).max(100).optional(),
  utm: LinkUtmSchema.nullish(),
});

export type CreatePostInput = z.infer<typeof createPostSchema>;

export const updatePostSchema = z.object({
  expectedUpdatedAt: z.iso.datetime().optional(),
  imageFit: ImageFitSchema.optional(),
  message: z.string().default(""),
  accountIds: AccountIdsSchema,
  postingMode: postingModeSchema.optional(),
  scheduledFor: z.iso.datetime().optional(),
  repeatDates,
  accountOptions: AccountOptionsMapSchema.optional(),
  accountOverrides: AccountOverridesMapSchema.optional(),
  repost: RepostSettingsSchema.optional(),
  firstComment: FirstCommentSettingsSchema.optional(),
  media: z.array(MediaFileSchema).optional(),
  thread: ThreadSchema.optional(),
  quotePostId: z.string().min(1).nullable().optional(),
  utm: LinkUtmSchema.nullish(),
});

export type UpdatePostInput = z.infer<typeof updatePostSchema>;
