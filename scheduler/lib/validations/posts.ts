import {
  ImageFitSchema,
  AccountOptionsMapSchema,
  AccountOverridesMapSchema,
  AccountIdsSchema,
  MediaFileSchema,
  RepostSettingsSchema,
  ThreadSchema,
  createPostSchema as sdkCreatePostSchema,
} from "@simple-post/sdk";
import { z } from "zod";

import { accountSchedulesSchema } from "@/lib/posting/account-schedules";
import { timeZoneSchema } from "@/lib/preferences/publishing";

// Schemas shared with the @simple-post/server HTTP API live in @simple-post/sdk.
// Scheduler-specific schemas (e.g. updatePostSchema) stay here.
export { validationRequestSchema } from "@simple-post/sdk";
export type { ValidationRequestInput } from "@simple-post/sdk";

export const postingModeSchema = z.enum(["now", "schedule", "draft"]);

// "next_slot" (advanced scheduling) schedules into the next free posting slot
// of each platform; it is only accepted for accounts with the BIGBANG feature.
export const requestPostingModeSchema = z.enum(["now", "schedule", "draft", "next_slot"]);

// Advanced scheduling inputs. Sending any of them without the BIGBANG feature
// is rejected with 403 by the post endpoints.
const advancedSchedulingFields = {
  categoryId: z.string().min(1).max(100).nullable().optional(),
  accountSchedules: accountSchedulesSchema
    .optional()
    .describe(
      "Per-account publish times (advanced scheduling). With postingMode schedule or draft; scheduledFor is derived from the earliest time.",
    ),
  timeZone: timeZoneSchema
    .optional()
    .describe('IANA timezone used by postingMode "next_slot". Defaults to the account timezone preference.'),
};

export const createPostSchema = sdkCreatePostSchema.extend({
  postingMode: requestPostingModeSchema.default("schedule"),
  scheduledFor: z.iso.datetime().optional(),
  quotePostId: z.string().min(1).optional(),
  ...advancedSchedulingFields,
});

export type CreatePostInput = z.infer<typeof createPostSchema>;

export const updatePostSchema = z.object({
  expectedUpdatedAt: z.iso.datetime().optional(),
  imageFit: ImageFitSchema.optional(),
  message: z.string().default(""),
  accountIds: AccountIdsSchema,
  postingMode: requestPostingModeSchema.optional(),
  scheduledFor: z.iso.datetime().optional(),
  accountOptions: AccountOptionsMapSchema.optional(),
  accountOverrides: AccountOverridesMapSchema.optional(),
  repost: RepostSettingsSchema.optional(),
  media: z.array(MediaFileSchema).optional(),
  thread: ThreadSchema.optional(),
  quotePostId: z.string().min(1).nullable().optional(),
  ...advancedSchedulingFields,
});

/** True when the request uses an advanced scheduling input (BIGBANG only). */
export function usesAdvancedScheduling(input: {
  postingMode?: string;
  categoryId?: string | null;
  accountSchedules?: unknown;
}): boolean {
  return input.postingMode === "next_slot" || input.accountSchedules !== undefined || input.categoryId != null;
}

export type UpdatePostInput = z.infer<typeof updatePostSchema>;
