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
import { accountSchedulesSchema } from "@/lib/posting/account-schedules";
import { repeatRuleSchema } from "@/lib/posting/repeat-dates";
import { timeZoneSchema } from "@/lib/preferences/publishing";

// Schemas shared with the @simple-post/server HTTP API live in @simple-post/sdk.
// Scheduler-specific schemas (e.g. updatePostSchema) stay here.
export const validationRequestSchema = sdkValidationRequestSchema.extend({
  utm: LinkUtmSchema.nullish(),
});
export type ValidationRequestInput = z.infer<typeof validationRequestSchema>;

export const postingModeSchema = z.enum(["now", "schedule", "draft"]);

// "next_slot" (advanced scheduling) schedules into the next free posting slot
// of each platform; it is only accepted for accounts with the BIGBANG feature.
export const requestPostingModeSchema = z.enum(["now", "schedule", "draft", "next_slot"]);

// Advanced scheduling inputs. Sending any of them without the BIGBANG feature
// is rejected with 403 by the post endpoints.
const BIGBANG_REQUIRED = "Requires the advanced scheduling feature; returns 403 otherwise.";
const POSTING_MODE_DESCRIPTION = `now, schedule or draft. "next_slot" schedules each platform into its next free posting slot. ${BIGBANG_REQUIRED.replace("Requires", '"next_slot" requires')}`;

const advancedSchedulingFields = {
  categoryId: z
    .string()
    .min(1)
    .max(100)
    .nullable()
    .optional()
    .describe(`The post's category id (null removes it on update). ${BIGBANG_REQUIRED}`),
  accountSchedules: accountSchedulesSchema
    .optional()
    .describe(
      `Per-account publish times. With postingMode schedule or draft; scheduledFor is derived from the earliest time. ${BIGBANG_REQUIRED}`,
    ),
  timeZone: timeZoneSchema
    .optional()
    .describe(
      `IANA timezone used by postingMode "next_slot". Defaults to the account timezone preference. ${BIGBANG_REQUIRED}`,
    ),
};
const repeatDates = z.array(z.iso.datetime()).min(1).max(51).optional();

export const createPostSchema = sdkCreatePostSchema.extend({
  postingMode: requestPostingModeSchema.default("schedule").describe(POSTING_MODE_DESCRIPTION),
  scheduledFor: z.iso.datetime().optional(),
  repeatDates,
  repeatRule: repeatRuleSchema.nullish(),
  quotePostId: z.string().min(1).optional(),
  ...advancedSchedulingFields,
  recycledFromId: z.string().min(1).max(100).optional(),
  utm: LinkUtmSchema.nullish(),
});

export type CreatePostInput = z.infer<typeof createPostSchema>;

export const updatePostSchema = z.object({
  expectedUpdatedAt: z.iso.datetime().optional(),
  imageFit: ImageFitSchema.optional(),
  message: z.string().default(""),
  accountIds: AccountIdsSchema,
  postingMode: requestPostingModeSchema.optional().describe(POSTING_MODE_DESCRIPTION),
  scheduledFor: z.iso.datetime().optional(),
  repeatDates,
  repeatRule: repeatRuleSchema.nullish(),
  accountOptions: AccountOptionsMapSchema.optional(),
  accountOverrides: AccountOverridesMapSchema.optional(),
  repost: RepostSettingsSchema.optional(),
  firstComment: FirstCommentSettingsSchema.optional(),
  media: z.array(MediaFileSchema).optional(),
  thread: ThreadSchema.optional(),
  quotePostId: z.string().min(1).nullable().optional(),
  ...advancedSchedulingFields,
  utm: LinkUtmSchema.nullish(),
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
