import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { serverMessage } from "@/lib/i18n/server";
import { fetchFreshProfilePicture } from "@/lib/oauth/profile-picture";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { BadRequestError } from "@/lib/utils/errors";

import type { Prisma } from "@prisma/client";

const PROXIED_PLATFORMS = new Set(["x", "linkedin", "threads", "instagram", "facebook", "tiktok"]);

function normalizePlatform(platform: string): string {
  return platform.toLowerCase() === "twitter" ? "x" : platform.toLowerCase();
}

function normalizeAvatarUrl(url: string, platform: string): URL {
  const normalizedUrl = new URL(url);
  if (normalizedUrl.protocol === "http:") {
    normalizedUrl.protocol = "https:";
  }

  if (normalizePlatform(platform) === "x") {
    normalizedUrl.pathname = normalizedUrl.pathname.replace("_400x400.", "_normal.");
  }

  return normalizedUrl;
}

function isAllowedAvatarHost(url: URL, platform: string): boolean {
  const host = url.hostname.toLowerCase();
  const platformId = normalizePlatform(platform);

  if (platformId === "x") {
    return host === "pbs.twimg.com" || host === "abs.twimg.com" || host.endsWith(".twimg.com");
  }

  if (platformId === "linkedin") {
    return host === "media.licdn.com" || host.endsWith(".licdn.com");
  }

  if (platformId === "tiktok")
    return [".tiktokcdn.com", ".tiktokcdn-us.com", ".tiktokcdn-eu.com", ".tiktok.com", ".tiktokv.com"].some((suffix) =>
      host.endsWith(suffix),
    );
  if (["threads", "instagram", "facebook"].includes(platformId)) {
    return (
      host.endsWith(".fbcdn.net") ||
      host.endsWith(".fbsbx.com") ||
      host === "cdninstagram.com" ||
      host.endsWith(".cdninstagram.com")
    );
  }

  return false;
}

/** Platforms whose picture links expire or refuse other sites, so SimplePost serves the image. */
export function usesAvatarProxy(platform: string): boolean {
  return PROXIED_PLATFORMS.has(normalizePlatform(platform));
}

function getAllowedAvatarUrl(value: string | null, platform: string): URL | null {
  if (!value) return null;

  try {
    const url = normalizeAvatarUrl(value, platform);
    return url.protocol === "https:" &&
      !url.port &&
      !url.username &&
      !url.password &&
      isAllowedAvatarHost(url, platform)
      ? url
      : null;
  } catch {
    return null;
  }
}

async function fetchAvatar(url: URL | null): Promise<Response | null> {
  if (!url) return null;

  try {
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6000) });
    const contentType = response.headers.get("content-type") ?? "";
    return response.ok && contentType.toLowerCase().startsWith("image/") ? response : null;
  } catch {
    return null;
  }
}

export const avatarAccountSelect = {
  id: true,
  platform: true,
  platformAccountId: true,
  profilePicture: true,
  accessToken: true,
  refreshToken: true,
  tokenMetadata: true,
} satisfies Prisma.ConnectedAccountSelect;

/** The account's picture. Callers decide who may see it. Renews an expired picture link on the way. */
export async function accountAvatarResponse(
  account: Prisma.ConnectedAccountGetPayload<{ select: typeof avatarAccountSelect }>,
): Promise<Response> {
  const platform = normalizePlatform(account.platform);
  if (!PROXIED_PLATFORMS.has(platform)) {
    throw new BadRequestError(serverMessage("Avatar proxy is not supported for this platform"));
  }

  const storedAvatarUrl = getAllowedAvatarUrl(account.profilePicture, platform);
  if (account.profilePicture && !storedAvatarUrl) {
    throw new BadRequestError(serverMessage("Account profile picture URL is not supported"));
  }

  let imageResponse = await fetchAvatar(storedAvatarUrl);

  if (!imageResponse) {
    const { accessToken, tokenMetadata } = decryptConnectedAccountSecrets(account);
    const freshProfilePicture =
      platform === "instagram" && usesInstagramFacebookLogin(tokenMetadata)
        ? await fetchFreshProfilePicture(platform, accessToken, account.platformAccountId)
        : await fetchFreshProfilePicture(platform, accessToken);
    const freshAvatarUrl = getAllowedAvatarUrl(freshProfilePicture, platform);

    imageResponse = await fetchAvatar(freshAvatarUrl);
    if (imageResponse && freshProfilePicture && freshProfilePicture !== account.profilePicture) {
      await prisma.connectedAccount.update({
        where: { id: account.id },
        data: { profilePicture: freshProfilePicture },
      });
    }
  }

  if (!imageResponse) {
    return new Response(null, {
      // A photo is optional. An empty response lets AvatarFallback render
      // the platform icon without classifying this as an application outage.
      status: 204,
      headers: {
        "Cache-Control": "private, max-age=300",
      },
    });
  }

  const contentType = imageResponse.headers.get("content-type") ?? "application/octet-stream";
  return new Response(await imageResponse.arrayBuffer(), {
    status: 200,
    headers: {
      "Cache-Control": "private, max-age=300, stale-while-revalidate=86400",
      "Content-Type": contentType,
    },
  });
}
