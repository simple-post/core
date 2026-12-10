import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { assertSupportedAccounts } from "@/lib/youtube/api-access";

export const timeZoneSchema = z
  .string()
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value }).format();
      return true;
    } catch {
      return false;
    }
  }, "Choose a valid IANA timezone, such as Europe/Berlin.");
export const publishingSettingsSchema = z
  .object({
    timeZone: timeZoneSchema.optional(),
    calendarView: z.enum(["day", "week", "month"]).optional(),
    defaultAccountIds: z.array(z.string().min(1)).max(50).optional(),
  })
  .strict();

export async function readPublishingPreferences(userId: string, excludeYouTube = false) {
  const saved = await prisma.userPublishingPreferences.findUnique({ where: { userId } });
  const ids = saved?.defaultAccountIds ?? [];
  const hidden =
    excludeYouTube && ids.length > 0
      ? await prisma.connectedAccount.findMany({
          where: { userId, platform: "youtube", id: { in: ids } },
          select: { id: true },
        })
      : [];
  return {
    timeZone: saved?.timeZone ?? "UTC",
    timeZoneConfirmed: !!saved?.timeZone,
    calendarView: (saved?.calendarView ?? "week") as "day" | "week" | "month",
    defaultAccountIds: ids.filter((id) => !hidden.some((account) => account.id === id)),
    hasSavedDestinations: Boolean(saved?.destinationDefaultsSavedAt || saved?.defaultAccountIds?.length),
  };
}

export async function updatePublishingPreferences(
  userId: string,
  input: z.infer<typeof publishingSettingsSchema>,
  excludeYouTube = false,
) {
  const set = publishingSettingsSchema.parse(input);
  if (set.defaultAccountIds) {
    set.defaultAccountIds = [...new Set(set.defaultAccountIds)];
    if (excludeYouTube) await assertSupportedAccounts(userId, set.defaultAccountIds);
    const count = await prisma.connectedAccount.count({
      where: { userId, workspaceId: null, id: { in: set.defaultAccountIds } },
    });
    if (count !== set.defaultAccountIds.length) throw new Error("One or more destinations are no longer connected.");
  }
  const values = {
    ...set,
    ...(set.defaultAccountIds && { destinationDefaultsSavedAt: new Date() }),
  };
  await prisma.userPublishingPreferences.upsert({ where: { userId }, create: { userId, ...values }, update: values });
  return readPublishingPreferences(userId, excludeYouTube);
}
