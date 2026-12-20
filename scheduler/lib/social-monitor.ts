import { Feature } from "@prisma/client";

import { getUserFeatures } from "@/lib/features";

export function tagFor(platform: string) {
  const name = platform.toLowerCase() === "twitter" ? "x" : platform;
  return Feature[("SOCIAL_MONITOR_" + name.toUpperCase()) as keyof typeof Feature];
}
export async function allowedPlatforms(owner: string, actor = owner) {
  const grants = await getUserFeatures(owner);
  const caller = actor === owner ? grants : await getUserFeatures(actor);
  return grants
    .filter((tag) => tag.startsWith("SOCIAL_MONITOR_") && caller.includes(tag))
    .flatMap((tag) => {
      const p = tag.slice("SOCIAL_MONITOR_".length).toLowerCase();
      return p === "x" ? ["x", "twitter"] : [p];
    });
}
