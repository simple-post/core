import { Feature } from "@prisma/client";

import { getUserFeatures } from "@/lib/features";

export function tagFor(platform: string) {
  const name = platform.toLowerCase() === "twitter" ? "x" : platform;
  return Feature[("IMPORT_EXTERNAL_" + name.toUpperCase()) as keyof typeof Feature];
}
export async function allowedPlatforms(owner: string, actor = owner) {
  const grants = await getUserFeatures(owner);
  const caller = actor === owner ? grants : await getUserFeatures(actor);
  return grants
    .filter((tag) => tag.startsWith("IMPORT_EXTERNAL_") && caller.includes(tag))
    .flatMap((tag) => {
      const p = tag.slice("IMPORT_EXTERNAL_".length).toLowerCase();
      return p === "x" ? ["x", "twitter"] : [p];
    });
}
export async function allowsPlatform(load: typeof allowedPlatforms, userId: string, platform: string) {
  const grants = await load(userId);
  return grants.includes(platform);
}
