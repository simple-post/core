import { locales } from "@/lib/i18n/locales";
import { RELEASE_NOTES, releaseNotesFileSchema, whatsNewFor, type ReleaseNote } from "@/lib/whats-new/release-notes";
import releaseNotesFile from "@/release-notes/release-notes.json";

it("keeps the shipped release notes valid, unique and newest first", () => {
  expect(releaseNotesFileSchema.safeParse(releaseNotesFile).success).toBe(true);
  expect(RELEASE_NOTES.length).toBeGreaterThanOrEqual(3);
  for (const entry of RELEASE_NOTES) {
    expect(entry.id.startsWith(entry.date)).toBe(true);
    expect(entry.agentHint.length).toBeGreaterThan(20);
    // Translations, when present, cover every non-English locale.
    if (entry.localized) expect(Object.keys(entry.localized).sort()).toEqual(locales.filter((l) => l !== "en").sort());
  }
});

it("rejects malformed release notes", () => {
  const valid = RELEASE_NOTES[0];
  const file = (entry: Record<string, unknown>) => ({ version: 1, entries: [entry] });
  for (const broken of [
    { ...valid, id: "no-date" },
    { ...valid, date: "2026-13-40" },
    { ...valid, surfaces: [] },
    { ...valid, surfaces: ["watch"] },
    { ...valid, importance: "urgent" },
    { ...valid, title: "x".repeat(81) },
    { ...valid, minAppVersion: "v1" },
    { ...valid, extra: true },
    { ...valid, localized: { xx: { title: "t", summary: "s" } } },
  ])
    expect(releaseNotesFileSchema.safeParse(file(broken)).success).toBe(false);
  expect(releaseNotesFileSchema.safeParse({ version: 1, entries: [valid, valid] }).success).toBe(false);
  const older = { ...valid, id: "2020-01-01-older", date: "2020-01-01" };
  expect(releaseNotesFileSchema.safeParse({ version: 1, entries: [older, valid] }).success).toBe(false);
});

const notes: ReleaseNote[] = [
  {
    id: "2026-12-10-new",
    date: "2026-12-10",
    title: "New",
    summary: "S",
    agentHint: "Agent hint text",
    surfaces: ["web", "agent"],
    importance: "major",
    localized: { de: { title: "Neu", summary: "Z" } },
  },
  {
    id: "2026-12-01-ios",
    date: "2026-12-01",
    title: "iOS only",
    summary: "S",
    agentHint: "Agent hint text",
    surfaces: ["ios"],
    minAppVersion: "2.3",
    importance: "normal",
  },
  {
    id: "2026-11-01-old",
    date: "2026-11-01",
    title: "Old",
    summary: "S",
    agentHint: "Agent hint text",
    surfaces: ["web", "agent", "ios"],
    importance: "minor",
  },
];

it("filters by surface and app version and counts entries after the last visit as unseen", () => {
  const base = { notes, userCreatedAt: new Date("2026-01-01T00:00:00Z") };
  const web = whatsNewFor({ ...base, surface: "web", seenAt: new Date("2026-11-15T00:00:00Z") });
  expect(web.entries.map((entry) => [entry.id, entry.unseen])).toEqual([
    ["2026-12-10-new", true],
    ["2026-11-01-old", false],
  ]);
  expect(web.unseenCount).toBe(1);
  expect(whatsNewFor({ ...base, surface: "ios", seenAt: null, appVersion: "2.2.9" }).entries.map((e) => e.id)).toEqual([
    "2026-11-01-old",
  ]);
  expect(whatsNewFor({ ...base, surface: "ios", seenAt: null, appVersion: "2.3" }).unseenCount).toBe(2);
  expect(
    whatsNewFor({ ...base, surface: "agent", seenAt: null, since: new Date("2026-11-20T00:00:00Z") }).entries,
  ).toHaveLength(1);
  expect(whatsNewFor({ ...base, surface: "web", seenAt: null, locale: "de" }).entries[0].title).toBe("Neu");
});

it("does not present older releases as new to someone who just signed up", () => {
  expect(
    whatsNewFor({ notes, surface: "web", seenAt: null, userCreatedAt: new Date("2026-12-12T00:00:00Z") }).unseenCount,
  ).toBe(0);
});
