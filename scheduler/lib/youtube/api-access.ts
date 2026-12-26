import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/utils/errors";
import type { AccountResultsMap, SocialPost } from "@/types";

import type { Prisma } from "@prisma/client";

export function isExternalRestSession(session: { session?: { token?: string | null } | null }) {
  // These are server-assigned session kinds. An MCP bearer used against REST
  // is a REST client too. MCP tool handlers call their services directly.
  return ["api_key", "cli", "mcp"].includes(session.session?.token ?? "");
}

export const YOUTUBE_WEB_ONLY_GUIDE_URL = "https://docs.simplepost.social/youtube-web-app";
// Keep this sentence identical to the docs, website, CLI, standalone server and
// integration READMEs. Its translations are keyed by the English text.
export const YOUTUBE_WEB_ONLY_NOTICE =
  "Google requires SimplePost to keep YouTube in the signed-in web app. The MCP server, hosted API, CLI and external AI connectors cannot prepare, schedule or publish YouTube videos or access YouTube data.";
export const YOUTUBE_WEB_ONLY_MESSAGE = `${YOUTUBE_WEB_ONLY_NOTICE} Add YouTube in the web app: ${YOUTUBE_WEB_ONLY_GUIDE_URL}`;

export function youtubeUnsupported(): never {
  throw new ApiError(YOUTUBE_WEB_ONLY_MESSAGE, 403, "YOUTUBE_NOT_SUPPORTED");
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

/** Stands in for an error that can quote YouTube's response. */
export const YOUTUBE_RESULT_MESSAGE = "YouTube: open this post in the SimplePost web app to see what happened.";

function resultsWithoutYouTubeData(results: AccountResultsMap | null | undefined) {
  return (
    results &&
    Object.fromEntries(
      Object.entries(results).map(([id, result]) => {
        if (result.platform !== "youtube") return [id, result];
        const { accountId, platform, success, completedAt } = result;
        return [id, { accountId, platform, success, completedAt }];
      }),
    )
  );
}

function errorWithoutYouTubeData(message: string | null | undefined, results: AccountResultsMap | null | undefined) {
  if (!message) return undefined;
  const failed = Object.values(results ?? {}).filter((result) => !result.success);
  const others = failed.filter((result) => result.platform !== "youtube");
  return [
    ...others.map((result) => `${result.platform}: ${result.message ?? result.error ?? "failed"}`),
    ...(others.length === 0 || others.length < failed.length ? [YOUTUBE_RESULT_MESSAGE] : []),
  ].join("\n");
}

/**
 * A saved post as other apps may read it. What the user wrote, planned and can see the status of is SimplePost's
 * own data, so posts with YouTube are never hidden. What YouTube returned (video IDs, links, errors) is left out.
 */
export function externalPost<T extends SocialPost>(post: T, accounts: { id: string; platform: string }[]): T {
  const { accountResults, repostResults, firstCommentResults } = post;
  const results = [accountResults, repostResults, firstCommentResults].flatMap((map) => Object.values(map ?? {}));
  const platforms = [...new Set([...accounts, ...results].map(({ platform }) => platform).filter(Boolean))];
  if (!platforms.includes("youtube")) return { ...post, platforms };
  const channels = new Set(
    [...accounts.map(({ id, platform }) => ({ accountId: id, platform })), ...results]
      .filter(({ platform }) => platform === "youtube")
      .map(({ accountId }) => accountId),
  );
  const retryAccountIds = post.errorDetails?.retryAccountIds;
  return {
    ...post,
    platforms,
    accountResults: resultsWithoutYouTubeData(accountResults),
    repostResults: resultsWithoutYouTubeData(repostResults),
    firstCommentResults: resultsWithoutYouTubeData(firstCommentResults),
    threadResults:
      post.threadResults && Object.fromEntries(Object.entries(post.threadResults).filter(([id]) => !channels.has(id))),
    errorMessage: errorWithoutYouTubeData(post.errorMessage, accountResults),
    repostErrorMessage: errorWithoutYouTubeData(post.repostErrorMessage, repostResults),
    firstCommentErrorMessage: errorWithoutYouTubeData(post.firstCommentErrorMessage, firstCommentResults),
    errorDetails: retryAccountIds === undefined ? undefined : { retryAccountIds },
    repostErrorDetails: undefined,
    firstCommentErrorDetails: undefined,
  };
}

/** Changing a post with YouTube would prepare or schedule a YouTube video, which only the web app may do. */
export async function assertSupportedPost(userId: string, id: string) {
  const connected = await prisma.post.findFirst({
    where: { userId, id, accounts: { some: { platform: "youtube" } } },
    select: { id: true },
  });
  if (connected) youtubeUnsupported();
  // The connected-account relation disappears on disconnect. Published results
  // can still contain the channel's native video ID and URL afterwards.
  const historical = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM post WHERE "userId" = ${userId} AND id = ${id}
    AND ("accountResults" @? '$.* ? (@.platform == "youtube")'
      OR "firstCommentResults" @? '$.* ? (@.platform == "youtube")'
      OR "repostResults" @? '$.* ? (@.platform == "youtube")')
  `;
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
