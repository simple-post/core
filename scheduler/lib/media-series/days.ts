import { z } from "zod";

import { photoLimit } from "@/lib/photo-video/project";

import { maxDays, maxDayPhotos, layout, format, nextSlot, type Batch } from "./plan";
import { fitCut } from "./video";

const id = z.string().min(1).max(128);
export const groupsSchema = z
  .array(z.array(id).max(maxDayPhotos))
  .min(1)
  .max(maxDays)
  .refine((rows) => new Set(rows.flat()).size === rows.flat().length);
export const dayPlan = z
  .object({
    name: z.string().trim().min(1).max(80),
    albumId: id,
    zone: z.string().min(1).max(80),
    size: z.int().min(1).max(maxDayPhotos),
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
          assetIds: z.array(id).max(maxDayPhotos),
        }),
      )
      .min(1)
      .max(maxDays),
  })
  .refine((p) => groupsSchema.safeParse(p.rows.map((r) => r.assetIds)).success);
export type DayPlan = z.infer<typeof dayPlan>;
export type SavedDays = {
  messages?: string[];
  stages?: (string | null)[];
  id: string;
  revision: number;
  plan: DayPlan;
  runId?: string;
};
export function distribute(ids: string[], count = 3) {
  return Array.from({ length: count }, (_, i) =>
    ids.slice(Math.ceil((i * ids.length) / count), Math.ceil(((i + 1) * ids.length) / count)),
  );
}
export function newPlan(
  name: string,
  albumId: string,
  zone: string,
  first: string,
  groups: string[][],
  team: boolean,
): DayPlan {
  const plan = resize(
    {
      name: name.trim().slice(0, 80) || "Post series",
      albumId,
      zone,
      size: maxDayPhotos,
      action: team ? "draft" : "schedule",
      accountIds: [],
      rows: [
        {
          at: first,
          format: "photos",
          caption: "",
          assetIds: [],
          motion: "zoom_in",
          crop: "original",
          privacy: "private",
        },
      ],
    },
    groups.length,
  );
  return setGroups(plan, groups);
}
export function dayRows(p: DayPlan): Batch[] {
  return p.rows.map((row) => ({ ...row, accountId: p.accountIds[0] ?? "preview" }));
}
export function setGroups(plan: DayPlan, groups: string[][]): DayPlan {
  if (groups.length !== plan.rows.length) throw new Error("Check the number of days.");
  const rows = plan.rows.map((row, i) => {
    const assetIds = groups[i];
    const video = row.format === "video" && assetIds.length >= 2;
    if (video && assetIds.length > photoLimit)
      throw new Error("A video supports up to " + photoLimit + " photos. Switch this day to photos to add more.");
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
    if (groups[day].length >= maxDayPhotos) throw new Error("A post supports up to " + maxDayPhotos + " photos.");
    groups[day].push(id);
  }
  return setGroups(plan, groups);
}
