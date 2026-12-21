import { Feature } from "@prisma/client";

import { scopedFeaturePlatforms } from "@/lib/feature-platforms";
import { getUserFeatures } from "@/lib/features";

export function tagFor(platform: string) {
  const name = platform.toLowerCase() === "twitter" ? "x" : platform;
  return Feature[("INBOUND_MENTIONS_" + name.toUpperCase()) as keyof typeof Feature];
}
export async function allowedPlatforms(owner: string, actor = owner) {
  const grants = await getUserFeatures(owner);
  const caller = actor === owner ? grants : await getUserFeatures(actor);
  return grants
    .filter((tag) => tag.startsWith("INBOUND_MENTIONS_") && caller.includes(tag))
    .flatMap((tag) => {
      const p = tag.slice("INBOUND_MENTIONS_".length).toLowerCase();
      return p === "x" ? ["x", "twitter"] : [p];
    });
}
export async function allowsPlatform(load: typeof allowedPlatforms, userId: string, platform: string, actor = userId) {
  const grants = await load(userId, actor);
  return grants.includes(platform);
}

export async function oauthMentionPlatforms(owner: string, actor: string) {
  const grants = await allowedPlatforms(owner, actor);
  if (grants.length === 0) return [];
  const inbox = await scopedFeaturePlatforms("SOCIAL_INBOX", actor, owner);
  return grants.filter((p) => !inbox || inbox.includes(p));
}
