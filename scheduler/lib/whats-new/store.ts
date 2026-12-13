import type { Locale } from "@/lib/i18n/locales";
import { prisma } from "@/lib/prisma";
import { NotFoundError } from "@/lib/utils/errors";

import { whatsNewFor, type ReleaseNoteSurface } from "./release-notes";

/** Agents keep their own reading position, so the app panel and a chat never hide news from each other. */
function seenField(surface: ReleaseNoteSurface) {
  return surface === "agent" ? "agentWhatsNewSeenAt" : "whatsNewSeenAt";
}

export async function getWhatsNew(
  userId: string,
  options: { surface: ReleaseNoteSurface; appVersion?: string; since?: Date; locale?: Locale },
) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { createdAt: true, whatsNewSeenAt: true, agentWhatsNewSeenAt: true },
  });
  if (!user) throw new NotFoundError();
  const seenAt = user[seenField(options.surface)];
  return {
    ...whatsNewFor({ ...options, seenAt, userCreatedAt: user.createdAt }),
    seenAt: seenAt?.toISOString() ?? null,
  };
}

export async function markWhatsNewSeen(userId: string, surface: ReleaseNoteSurface, now = new Date()) {
  await prisma.user.update({ where: { id: userId }, data: { [seenField(surface)]: now } });
  return { seenAt: now.toISOString() };
}

/** Cheap count for tool responses; never throws so it cannot break the response it decorates. */
export async function agentWhatsNewUnseen(userId: string): Promise<number | undefined> {
  try {
    const { unseenCount } = await getWhatsNew(userId, { surface: "agent" });
    return unseenCount;
  } catch {
    return undefined;
  }
}
