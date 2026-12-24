import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/utils/errors";

export function isExternalRestSession(session: { session?: { token?: string | null } | null }) {
  // These are server-assigned session kinds. An MCP bearer used against REST
  // is a REST client too. MCP tool handlers call their services directly.
  return ["api_key", "cli", "mcp"].includes(session.session?.token ?? "");
}

export function youtubeUnsupported(): never {
  throw new ApiError(
    "Google only allows SimplePost to offer YouTube in the signed-in web app. YouTube is unavailable through the SimplePost API, CLI and MCP.",
    403,
    "YOUTUBE_NOT_SUPPORTED",
  );
}

export async function assertSupportedAccounts(userId: string, ids: string[]) {
  if (ids.length === 0) return;
  if (ids.some((id) => id.toLowerCase() === "youtube")) youtubeUnsupported();
  const youtube = await prisma.connectedAccount.findFirst({
    where: { userId, platform: "youtube", id: { in: ids } },
    select: { id: true },
  });
  if (youtube) youtubeUnsupported();
}

// The connected-account relation disappears on disconnect. Published results
// can still contain the channel's native video ID and URL afterwards.
async function historicalYouTubePosts(userId: string, id?: string) {
  return prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM post WHERE "userId" = ${userId}
    ${id === undefined ? Prisma.empty : Prisma.sql`AND id = ${id}`}
    AND ("accountResults" @? '$.* ? (@.platform == "youtube")'
      OR "firstCommentResults" @? '$.* ? (@.platform == "youtube")'
      OR "repostResults" @? '$.* ? (@.platform == "youtube")')
  `;
}

export async function externalPostListFilter(userId: string): Promise<Prisma.PostWhereInput> {
  const historical = await historicalYouTubePosts(userId);
  return {
    accounts: { none: { platform: "youtube" } },
    ...(historical.length > 0 && { id: { notIn: historical.map((post) => post.id) } }),
  };
}

export async function assertSupportedPost(userId: string, id: string) {
  const connected = await prisma.post.findFirst({
    where: { userId, id, accounts: { some: { platform: "youtube" } } },
    select: { id: true },
  });
  if (connected) youtubeUnsupported();
  const historical = await historicalYouTubePosts(userId, id);
  if (historical.length > 0) youtubeUnsupported();
}

// A previous review can still be approved, retried or returned in history after
// the draft changes. Protect the whole team record, including those snapshots.
export const youtubeTeamPost = {
  OR: [
    { variants: { array_contains: [{ platform: "youtube" }] } },
    { reviews: { some: { snapshot: { path: ["variants"], array_contains: [{ platform: "youtube" }] } } } },
  ],
} satisfies Prisma.TeamPostWhereInput;
