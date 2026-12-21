import { z } from "zod";

// Browser-safe constants and schemas for post categories.

export const CATEGORY_COLORS = [
  "slate",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "indigo",
  "violet",
  "pink",
] as const;

export type CategoryColor = (typeof CATEGORY_COLORS)[number];

export const MAX_CATEGORIES_PER_SCOPE = 20;
export const CATEGORY_NAME_MAX_LENGTH = 40;

export const categoryNameSchema = z
  .string()
  .trim()
  .min(1, "Category name is required")
  .max(CATEGORY_NAME_MAX_LENGTH, `Category name must be at most ${CATEGORY_NAME_MAX_LENGTH} characters`);

export const categoryColorSchema = z.enum(CATEGORY_COLORS);

export const createCategorySchema = z.object({
  name: categoryNameSchema,
  color: categoryColorSchema.default("slate"),
  position: z.number().int().min(0).max(1000).optional(),
  paused: z.boolean().optional(),
  shuffle: z.boolean().optional(),
});

export const updateCategorySchema = z
  .object({
    name: categoryNameSchema.optional(),
    color: categoryColorSchema.optional(),
    position: z.number().int().min(0).max(1000).optional(),
    paused: z.boolean().optional(),
    shuffle: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "Provide at least one field to update");

export interface PostCategorySummary {
  id: string;
  name: string;
  color: CategoryColor;
  position: number;
  paused: boolean;
  shuffle: boolean;
}

export interface PostCategoryWithCounts extends PostCategorySummary {
  postCounts?: { drafts: number; scheduled: number; past: number; failed: number };
}
