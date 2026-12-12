import type { NextResponse } from "next/server";

import type { CallbackContext } from "@/lib/oauth/types";

import { handleBlueskyCallback } from "./bluesky";
import { handleFacebookCallback } from "./facebook";
import { handleGenericCallback } from "./generic";
import { handleGitHubCallback } from "./github";
import { handleInstagramCallback } from "./instagram";
import { handleThreadsCallback } from "./threads";
import { handleVimeoCallback } from "./vimeo";
import { handleWordPressCallback } from "./wordpress";
import { handleYouTubeCallback } from "./youtube";

const platformHandlers: Record<string, (ctx: CallbackContext) => Promise<NextResponse>> = {
  bluesky: handleBlueskyCallback,
  github: handleGitHubCallback,
  instagram: handleInstagramCallback,
  facebook: handleFacebookCallback,
  threads: handleThreadsCallback,
  wordpress: handleWordPressCallback,
  vimeo: handleVimeoCallback,
  youtube: handleYouTubeCallback,
};

export async function handlePlatformCallback(ctx: CallbackContext): Promise<NextResponse> {
  const handler = platformHandlers[ctx.platform] ?? handleGenericCallback;
  return handler(ctx);
}
