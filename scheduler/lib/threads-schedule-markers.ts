import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { BadRequestError, ConflictError } from "@/lib/utils/errors";

const handlePattern = /^[a-z0-9._]{1,30}$/i;
export const calendarMarkerSelect = {
  id: true,
  message: true,
  scheduledFor: true,
  handle: true,
  threadsUrl: true,
} as const;
export const recordThreadsScheduleSchema = z.strictObject({
  handle: z.string().regex(handlePattern).describe("Verified Threads profile handle without @."),
  message: z.string().max(10_000).describe("Exact caption or an empty string for a media-only post."),
  scheduledFor: z.iso.datetime({ offset: true }).describe("Time verified in Threads, including its UTC offset."),
  postUrl: z
    .url({ protocol: /^https$/ })
    .optional()
    .describe("Exact Threads post permalink if visible. Otherwise omit it to link to the profile."),
  idempotencyKey: z
    .string()
    .min(1)
    .max(200)
    .describe("One unique key for this confirmed schedule. Reuse it on retries."),
});

export async function recordThreadsSchedule(
  userId: string,
  input: z.infer<typeof recordThreadsScheduleSchema>,
  workspaceId: string | null = null,
) {
  const handle = input.handle.toLowerCase();
  let threadsUrl = `https://www.threads.com/@${handle}`;
  if (input.postUrl) {
    const url = new URL(input.postUrl);
    const match = /^\/@([a-z0-9._]+)\/post\/([a-z0-9_-]+)\/?$/i.exec(url.pathname);
    if (
      !["https://www.threads.com", "https://threads.com", "https://www.threads.net", "https://threads.net"].includes(
        url.origin,
      ) ||
      url.username ||
      url.password ||
      match?.[1].toLowerCase() !== handle
    ) {
      throw new BadRequestError("Provide the verified Threads post permalink for this profile, or omit it.");
    }
    threadsUrl += `/post/${match[2]}`;
  }
  const scheduledFor = new Date(input.scheduledFor);
  const { message, idempotencyKey } = input;
  const marker = await prisma.threadsScheduleMarker.upsert({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    create: { userId, workspaceId, idempotencyKey, handle, message, scheduledFor, threadsUrl },
    update: { idempotencyKey },
  });
  if (
    marker.workspaceId !== workspaceId ||
    marker.handle !== handle ||
    marker.scheduledFor.getTime() !== scheduledFor.getTime() ||
    marker.message !== message ||
    marker.threadsUrl !== threadsUrl
  ) {
    throw new ConflictError("This key already identifies a different Threads calendar entry.");
  }
  return { id: marker.id, handle, scheduledFor: scheduledFor.toISOString(), threadsUrl };
}

export function listThreadsScheduleMarkers(userId: string, from: Date, to: Date) {
  return prisma.threadsScheduleMarker.findMany({
    where: { userId, workspaceId: null, scheduledFor: { gte: from, lt: to } },
    select: calendarMarkerSelect,
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });
}
