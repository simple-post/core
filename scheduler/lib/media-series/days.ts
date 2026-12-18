import { z } from "zod";

import { layout, format, nextSlot, type Batch } from "./plan";
import { fitCut } from "./video";

const id = z.string().min(1).max(128);
export const groupsSchema = z
  .array(z.array(id).max(10))
  .min(1)
  .max(12)
  .refine((rows) => new Set(rows.flat()).size === rows.flat().length);
export const dayPlan = z
  .object({
    name: z.string().trim().min(1).max(80),
    albumId: id,
    zone: z.string().min(1).max(80),
    size: z.int().min(1).max(10),
    accountIds: z
      .array(id)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length),
    action: z.enum(["schedule", "draft", "review"]),
    rows: z
      .array(
        z.object({
          ...layout,
          format,
          at: z.iso.datetime(),
          caption: z.string().max(5000),
          assetIds: z.array(id).max(10),
        }),
      )
      .min(1)
      .max(12),
  })
  .refine(
    (p) =>
      groupsSchema.safeParse(p.rows.map((r) => r.assetIds)).success && p.rows.every((r) => r.assetIds.length <= p.size),
  );
export type DayPlan = z.infer<typeof dayPlan>;
export type SavedDays = { id: string; revision: number; plan: DayPlan; runId?: string };
export function dayRows(p: DayPlan): Batch[] {
  return p.rows.map((row) => ({ ...row, accountId: p.accountIds[0] ?? "preview" }));
}
export function setGroups(plan: DayPlan, groups: string[][]): DayPlan {
  if (groups.length !== plan.rows.length) throw new Error("Check the number of days.");
  const rows = plan.rows.map((row, i) => {
    const assetIds = groups[i];
    const video = row.format === "video" && assetIds.length >= 2;
    return {
      ...row,
      assetIds,
      format: video ? ("video" as const) : ("photos" as const),
      cut: video && row.cut ? fitCut(row.cut, assetIds.length) : undefined,
    };
  });
  return dayPlan.parse({ ...plan, rows });
}
export function resize(plan: DayPlan, count: number, first?: string): DayPlan {
  const rows = plan.rows.slice(0, count);
  while (rows.length < count)
    rows.push({
      at: nextSlot(rows.at(-1)!.at, 1, plan.zone),
      caption: "",
      format: "photos",
      assetIds: [],
      crop: "original",
      motion: "zoom_in",
      privacy: "private",
    });
  return {
    ...plan,
    rows: first ? rows.map((r, i) => ({ ...r, at: i ? nextSlot(first, i, plan.zone) : first })) : rows,
  };
}
export function togglePhoto(plan: DayPlan, day: number, id: string) {
  const groups = plan.rows.map((r) => r.assetIds.filter((x) => x !== id));
  if (!plan.rows[day].assetIds.includes(id)) {
    if (groups[day].length >= plan.size) throw new Error("Day full. Remove a photo or raise the daily limit.");
    groups[day].push(id);
  }
  return setGroups(plan, groups);
}
