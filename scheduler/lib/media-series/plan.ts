import { z } from "zod";

import { photoLimit } from "@/lib/photo-video/project";
import { localDateTime, scheduledInstant } from "@/lib/posting/local-date-time";

import { seriesCut } from "./video";

const id = z.string().min(1).max(128);
const distinct = (list: string[]) => new Set(list).size === list.length;
export const maxDayPhotos = 35;
export const maxDays = 31;
const ids = z.array(id).min(1).max(maxDayPhotos).refine(distinct);
export const format = z.enum(["photos", "video"]);
export const layout = {
  cut: seriesCut.optional(),
  crop: z.enum(["original", "square", "portrait"]),
  motion: z.enum(["zoom_in", "pan_left", "still"]),
  privacy: z.enum(["public", "private", "unlisted"]),
};
export const batchSchema = z
  .object({
    ...layout,
    format,
    assetIds: ids,
    accountId: id,
    caption: z.string().trim().max(5000),
    at: z.iso.datetime(),
  })
  .refine((row) => row.format !== "video" || !row.cut || row.cut.shots.length === row.assetIds.length)
  .refine(
    (row) => row.format !== "video" || (row.assetIds.length >= 2 && row.assetIds.length <= photoLimit),
    "A video needs at least two photos.",
  );
export const queueSchema = z.array(
  z.object({
    row: batchSchema,
    day: z
      .int()
      .min(0)
      .max(maxDays - 1)
      .optional(),
    prepared: z.int().nonnegative().optional(),
    generate: z.boolean(),
    error: z.string().optional(),
    retryAt: z.number().optional(),
  }),
);
export type Batch = z.infer<typeof batchSchema>;
export const sourceSchema = z.object({
  albumId: id,
  query: z.string().trim().min(1).max(400).optional(),
  sectionId: id.optional(),
  order: z.enum(["ordered", "shuffle", "section"]),
  size: z.int().min(1).max(10),
});
export type Source = z.infer<typeof sourceSchema>;
export const settingsSchema = z.object({
  brief: z.string().max(400),
  source: sourceSchema.nullable(),
  days: z.int().min(1).max(90),
  zone: z.string().min(1).max(80),
  first: z.iso.datetime(),
  accountIds: z.array(id).max(20).refine(distinct),
  repeat: z.boolean(),
  generate: z.boolean(),
  action: z.enum(["schedule", "draft", "review"]),
  posts: z
    .array(
      z.object({
        ...layout,
        format,
        sectionId: id,
        at: z.iso.datetime(),
        caption: z.string().max(5000),
        order: z.array(id).max(10).optional(),
      }),
    )
    .max(12),
});
export type Settings = z.infer<typeof settingsSchema>;
export const repeatSchema = sourceSchema
  .extend({
    ...layout,
    days: z.int().min(1).max(90),
    zone: z.string().max(80),
    format,
    accountId: id,
    caption: z.string().max(5000),
    generate: z.boolean(),
    brief: z.string().max(400),
  })
  .refine((r) => (r.order === "section" ? !r.sectionId : r.format !== "video" || r.size >= 2));
export const configSchema = z
  .object({
    brief: z.string().trim().max(400).optional(),
    workspaceId: id.nullable(),
    accountIds: z.array(id).min(1).max(20).refine(distinct).optional(),
    albumId: id.optional(),
    scoped: z.boolean().optional(),
    action: z.enum(["draft", "schedule", "review"]),
    repeat: repeatSchema.nullable(),
  })
  .refine(
    (c) => (c.workspaceId ? c.action !== "schedule" : c.action !== "review"),
    "Only team workspaces can use approvals. Team scheduling requires an approved post.",
  );
export type Config = z.infer<typeof configSchema>;
export const rowsSchema = z.array(batchSchema).min(1).max(maxDays);
export const startSchema = z.object({
  requestKey: z.uuid(),
  name: z.string().trim().min(1).max(80),
  config: configSchema,
  albumVersion: z.int().optional(),
  revision: z.int().optional(),
  rows: rowsSchema,
});
export type Destination = { id: string; platform: string; label: string };
export type Space = { id: string | null; name: string; accounts: Destination[] };
export type PlanSummary = {
  inFlight?: boolean;
  hasDrafts?: boolean;
  albumId?: string;
  id: string;
  name: string;
  brief?: string;
  status: string;
  error: string | null;
  nextAt: string;
  repeat: boolean;
  count: number;
  action: Config["action"];
  workspaceId: string | null;
  lastSlot: string | null;
  pending?: { prepared?: number; total?: number; day?: number; video?: boolean; slot: string; error?: string }[];
  outputs?: { postId: string; slot: string; day?: number; missing?: boolean }[];
};
export function draftsReady(status?: Pick<PlanSummary, "action" | "status" | "hasDrafts" | "inFlight">) {
  return status?.status === "done" && status.action === "draft" && !!status.hasDrafts && !status.inFlight;
}
export type Setup = { spaces: Space[]; series: PlanSummary[]; video: boolean; fitting: boolean };
export type Inventory = {
  series?: boolean;
  version?: number;
  complete?: boolean;
  sections: { id: string; photos: { id: string; key: string }[] }[];
};
export function nextSlot(at: string, days: number, zone: string) {
  const wall = new Date(localDateTime(new Date(at), zone) + ":00Z");
  wall.setUTCDate(wall.getUTCDate() + days);
  return scheduledInstant(wall.toISOString().slice(0, 16), zone);
}
export function batchPhotos(list: string[], size: number) {
  const rows: string[][] = [];
  for (let i = 0; i < list.length; i += size) rows.push(list.slice(i, i + size));
  return rows;
}
// Never cycle through exhausted material. A whole section stays intact.
export function chooseBatches(
  inventory: Inventory,
  source: Source,
  excluded: Set<string>,
  limit: number,
  random = Math.random,
  keepRemainder = false,
) {
  const seen = new Set(excluded);
  const sections = inventory.sections
    .map(({ photos }) =>
      photos.flatMap(({ id, key }) => {
        if (seen.has(id) || seen.has(key)) return [];
        seen.add(id);
        seen.add(key);
        return [id];
      }),
    )
    .filter((s) => s.length > 0);
  if (source.order === "section") return sections.slice(0, limit);
  const ids = sections.flat();
  if (source.order === "shuffle")
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
  return batchPhotos(ids.slice(0, limit * source.size), source.size).filter(
    (row) => keepRemainder || row.length === source.size,
  );
}
export function validateSlots(rows: Batch[], config: Config, now: number) {
  for (const [index, row] of rows.entries()) {
    if ((config.action !== "draft" || config.repeat) && Date.parse(row.at) <= now)
      throw new Error("Choose a future time for each post.");
    if (config.repeat && index > 0 && Date.parse(row.at) <= Date.parse(rows[index - 1].at))
      throw new Error("Recurring posts must be in time order.");
  }
  if (config.repeat) nextSlot(rows.at(-1)!.at, config.repeat.days, config.repeat.zone);
}
