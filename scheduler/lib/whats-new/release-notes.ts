import * as z from "zod";

import { locales, type Locale } from "@/lib/i18n/locales";
import releaseNotesFile from "@/release-notes/release-notes.json";

export const RELEASE_NOTE_SURFACES = ["web", "ios", "android", "agent"] as const;
export type ReleaseNoteSurface = (typeof RELEASE_NOTE_SURFACES)[number];

const localizedText = z.object({ title: z.string().min(1).max(80), summary: z.string().min(1).max(280) }).strict();

export const releaseNoteSchema = z
  .object({
    id: z.string().regex(/^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/, "id starts with the date, then a kebab-case slug"),
    date: z.iso.date(),
    title: z.string().min(1).max(80),
    summary: z.string().min(1).max(280),
    agentHint: z.string().min(1).max(240),
    surfaces: z.array(z.enum(RELEASE_NOTE_SURFACES)).min(1),
    minAppVersion: z
      .string()
      .regex(/^\d+(\.\d+){0,2}$/)
      .optional(),
    importance: z.enum(["minor", "normal", "major"]),
    /** Optional translations keyed by UI locale; English is the source. */
    localized: z
      .record(z.string(), localizedText)
      .refine((value) => Object.keys(value).every((locale) => (locales as string[]).includes(locale)), {
        message: "Unknown locale",
      })
      .optional(),
  })
  .strict()
  .refine((entry) => entry.id.startsWith(entry.date), { message: "id must start with the entry date", path: ["id"] });

export const releaseNotesFileSchema = z
  .object({ version: z.literal(1), entries: z.array(releaseNoteSchema) })
  .strict()
  .refine((file) => new Set(file.entries.map((entry) => entry.id)).size === file.entries.length, {
    message: "Release note IDs must be unique",
  })
  .refine((file) => file.entries.every((entry, index, all) => index === 0 || all[index - 1].date >= entry.date), {
    message: "Release notes must be sorted newest first",
  });

export type ReleaseNote = z.infer<typeof releaseNoteSchema>;

/** Parsed once at module load; a malformed file fails the build and the schema test. */
export const RELEASE_NOTES: ReleaseNote[] = releaseNotesFileSchema.parse(releaseNotesFile).entries;

export interface WhatsNewEntry {
  id: string;
  date: string;
  title: string;
  summary: string;
  agentHint: string;
  importance: ReleaseNote["importance"];
  unseen: boolean;
}

function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Midnight UTC of the entry date; anything after the reader's last visit is unseen. */
export function releaseNoteTime(entry: Pick<ReleaseNote, "date">): number {
  return Date.parse(`${entry.date}T00:00:00Z`);
}

/**
 * Entries for one surface, newest first. Readers who have never opened What's
 * New only see entries newer than their account as unseen, so a brand-new
 * user is not greeted with a backlog of "new" features.
 */
export function whatsNewFor(options: {
  surface: ReleaseNoteSurface;
  seenAt: Date | null;
  userCreatedAt: Date;
  appVersion?: string;
  since?: Date;
  locale?: Locale;
  notes?: ReleaseNote[];
}): { entries: WhatsNewEntry[]; unseenCount: number } {
  const baseline = (options.seenAt ?? options.userCreatedAt).getTime();
  const entries = (options.notes ?? RELEASE_NOTES)
    .filter((entry) => entry.surfaces.includes(options.surface))
    .filter(
      (entry) =>
        !entry.minAppVersion || !options.appVersion || compareVersions(options.appVersion, entry.minAppVersion) >= 0,
    )
    .filter((entry) => !options.since || releaseNoteTime(entry) > options.since.getTime())
    .map((entry) => {
      const text = (options.locale && entry.localized?.[options.locale]) || entry;
      return {
        id: entry.id,
        date: entry.date,
        title: text.title,
        summary: text.summary,
        agentHint: entry.agentHint,
        importance: entry.importance,
        unseen: releaseNoteTime(entry) > baseline,
      };
    });
  return { entries, unseenCount: entries.filter((entry) => entry.unseen).length };
}
