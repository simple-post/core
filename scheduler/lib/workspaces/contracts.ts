import { AccountOptionsValueSchema, MAX_THREAD_SEGMENTS, PlatformSchema, RepostSettingsSchema } from "@simple-post/sdk";
import { z } from "zod";

import { LinkUtmSchema } from "@/lib/link-utm/schema";
import { repeatRuleSchema } from "@/lib/posting/repeat-dates";

import { customWorkspaceColorPattern, workspaceColors, type WorkspaceColor } from "./colors";
import { roles } from "./roles";

export const workspaceIdSchema = z.string().min(1).max(128);
const id = workspaceIdSchema;
const name = z.string().trim().min(1).max(80);
const role = z.enum(roles);
const timestamp = z.iso.datetime().transform((value) => new Date(value).toISOString());
const workspaceColor = z
  .union([z.enum(workspaceColors), z.string().regex(customWorkspaceColorPattern, "Enter a six-digit hex color")])
  .transform((color) => color.toLowerCase() as WorkspaceColor);
const logo = z
  .string()
  .max(1_400_000)
  .regex(/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i)
  .nullable()
  .optional();
export const personalWorkspaceFields = z.object({ name, color: workspaceColor, logo });
export const workspaceFields = z.object({
  name,
  color: workspaceColor.optional(),
  icon: z.string().trim().min(1).max(12),
  description: z.string().trim().max(500),
});
export const variantSchema = z.object({
  platform: PlatformSchema,
  caption: z.string(),
  accountId: id.nullable(),
  destination: z
    .object({ label: z.string().max(512), platformAccountId: id })
    .nullable()
    .default(null),
  fileIds: z.array(id),
  options: AccountOptionsValueSchema.catchall(z.json()),
  thumbnailFileId: id.nullish(),
  thread: z
    .array(z.object({ message: z.string().default(""), fileIds: z.array(id).default([]) }))
    .max(MAX_THREAD_SEGMENTS)
    .optional(),
});
export const snapshotSchema = z.object({
  title: name,
  repeatRule: repeatRuleSchema.nullish(),
  plannedAt: timestamp.nullable(),
  categoryId: id.nullish(),
  quotePostId: id.nullish(),
  repost: RepostSettingsSchema.nullish(),
  utm: LinkUtmSchema.nullish(),
  variants: z
    .array(variantSchema)
    .min(1)
    .refine(
      (v) => new Set(v.map((item) => item.accountId ?? `draft:${item.platform}`)).size === v.length,
      "Choose each account once",
    ),
});
const fields = snapshotSchema.omit({ title: true }).extend({
  repeatDates: z.array(timestamp).min(1).max(51).optional(),
  intent: z.enum(["now", "schedule", "review"]).optional(),
  ownerId: id.nullable(),
  dueAt: timestamp.nullable(),
});
const postRef = { postId: id, revision: z.int().positive() };
const membership = { role, approver: z.boolean() };
const settingsCommands = [
  workspaceFields.extend({ action: z.literal("settings"), logo }),
  z.object({ action: z.literal("deleteWorkspace"), name }),
  z.object({
    action: z.literal("invite"),
    email: z
      .email()
      .max(254)
      .transform((v) => v.toLowerCase()),
    ...membership,
  }),
  z.object({ action: z.literal("revoke"), inviteId: id }),
  z.object({ action: z.literal("resendInvite"), inviteId: id }),
  z.object({ action: z.literal("removeFile"), fileId: id }),
  z.object({ action: z.literal("member"), userId: id, ...membership }),
  z.object({ action: z.literal("remove"), userId: id }),
] as const;

const postCommands = [
  fields.extend({ action: z.literal("createPost") }),
  fields.extend({ action: z.literal("edit"), ...postRef }),
  z.object({ action: z.literal("approve"), ...postRef }),
  z.object({ action: z.literal("deletePost"), ...postRef }),
  z.object({ action: z.literal("move"), ...postRef, stateId: id }),
  z.object({ action: z.literal("submit"), ...postRef }),
  z
    .object({
      action: z.literal("decide"),
      postId: id,
      reviewId: id,
      outcome: z.enum(["approved", "changes"]),
      body: z.string().trim().max(4000),
    })
    .refine((value) => value.outcome === "approved" || value.body.length > 0, {
      path: ["body"],
      message: "Describe the changes you’re requesting.",
    }),
  z.object({ action: z.literal("comment"), postId: id, body: z.string().trim().min(1).max(4000) }),
  z
    .object({
      action: z.literal("release"),
      postId: id,
      reviewId: id,
      plannedAt: timestamp.optional(),
      immediate: z.boolean().optional(),
    })
    .refine((request) => !(request.immediate && request.plannedAt)),
  z.object({ action: z.literal("retry"), postId: id, reviewId: id }),
] as const;

export const workspaceSettingsCommandSchema = z.discriminatedUnion("action", settingsCommands);
export const workspacePostCommandSchema = z.discriminatedUnion("action", postCommands);
export const commandSchema = z.discriminatedUnion("action", [...settingsCommands, ...postCommands]);
export type WorkspaceCommand = z.infer<typeof commandSchema>;
export type Variant = z.infer<typeof variantSchema>;
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Actor = { id: string; name: string; email: string; emailVerified: boolean };
export function variantFileIds(variant: Variant): string[] {
  return [
    ...(variant.thumbnailFileId ? [variant.thumbnailFileId] : []),
    ...variant.fileIds,
    ...(variant.thread ?? []).flatMap((segment) => segment.fileIds),
  ];
}
