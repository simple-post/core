import authRoutes from "@/app/api/auth/[...all]/openapi";
import cliAuthorizeRoutes from "@/app/api/cli/authorize/openapi";
import cliTokenRoutes from "@/app/api/cli/token/openapi";
import connectPlatformRoutes from "@/app/api/connect/[platform]/openapi";
import connectCallbackRoutes from "@/app/api/connect/callback/[platform]/openapi";
import discordCallbackRoutes from "@/app/api/connect/callback/discord/openapi";
import connectDiscordRoutes from "@/app/api/connect/discord/openapi";
import connectDiscourseRoutes from "@/app/api/connect/discourse/openapi";
import connectFarcasterRoutes from "@/app/api/connect/farcaster/openapi";
import connectForemRoutes from "@/app/api/connect/forem/openapi";
import googleBusinessOpenRoutes from "@/app/api/connect/googlebusiness/openapi";
import connectHandoffRoutes from "@/app/api/connect/handoff/openapi";
import connectLemmyRoutes from "@/app/api/connect/lemmy/openapi";
import connectMastodonRoutes from "@/app/api/connect/mastodon/openapi";
import connectMatrixRoutes from "@/app/api/connect/matrix/openapi";
import connectNostrRoutes from "@/app/api/connect/nostr/openapi";
import connectPeerTubeRoutes from "@/app/api/connect/peertube/openapi";
import connectPendingRoutes from "@/app/api/connect/pending/[id]/openapi";
import connectTelegramRoutes from "@/app/api/connect/telegram/openapi";
import internalDispatchRoutes from "@/app/api/internal/scheduled-posts/dispatch/openapi";
import oauthAuthorizeRoutes from "@/app/api/oauth/authorize/openapi";
import oauthRegisterRoutes from "@/app/api/oauth/register/openapi";
import oauthRevokeRoutes from "@/app/api/oauth/revoke/openapi";
import oauthTokenRoutes from "@/app/api/oauth/token/openapi";
import oauthUserInfoRoutes from "@/app/api/oauth/userinfo/openapi";
import openApiRoutes from "@/app/api/openapi.json/openapi";
import accountAvatarRoutes from "@/app/api/v1/accounts/[id]/avatar/openapi";
import accountBoardsRoutes from "@/app/api/v1/accounts/[id]/boards/openapi";
import accountRoutes from "@/app/api/v1/accounts/[id]/openapi";
import accountTikTokCreatorInfoRoutes from "@/app/api/v1/accounts/[id]/tiktok/creator-info/openapi";
import youtubeLibraryRoutes from "@/app/api/v1/accounts/[id]/youtube/library/openapi";
import youtubeVideoRoutes from "@/app/api/v1/accounts/[id]/youtube/videos/[videoId]/openapi";
import accountsRoutes from "@/app/api/v1/accounts/openapi";
import analyticsAccountsRoutes from "@/app/api/v1/analytics/accounts/openapi";
import analyticsPostsRoutes from "@/app/api/v1/analytics/posts/openapi";
import analyticsRefreshRoutes from "@/app/api/v1/analytics/refresh/openapi";
import analyticsSummaryRoutes from "@/app/api/v1/analytics/summary/openapi";
import apiKeyRoute from "@/app/api/v1/api-keys/[id]/openapi";
import apiKeyRotateRoutes from "@/app/api/v1/api-keys/[id]/rotate/openapi";
import apiKeyRoutes from "@/app/api/v1/api-keys/openapi";
import featureRoutes from "@/app/api/v1/features/openapi";
import googleBusinessRoutes from "@/app/api/v1/googlebusiness/openapi";
import pabblyPostRoutes from "@/app/api/v1/integrations/pabbly/posts/openapi";
import postingSlotsRoutes from "@/app/api/v1/posting-slots/openapi";
import postAnalyticsRoutes from "@/app/api/v1/posts/[id]/analytics/openapi";
import postRoutes from "@/app/api/v1/posts/[id]/openapi";
import reconcilePostRoutes from "@/app/api/v1/posts/[id]/reconcile/openapi";
import repostPostRoutes from "@/app/api/v1/posts/[id]/repost/openapi";
import retryPostRoutes from "@/app/api/v1/posts/[id]/retry/openapi";
import postsCalendarRoutes from "@/app/api/v1/posts/calendar/openapi";
import postsRoutes from "@/app/api/v1/posts/openapi";
import repostSettingsRoutes from "@/app/api/v1/repost-settings/openapi";
import socialQueryRoutes from "@/app/api/v1/social/inbox/openapi";
import socialRefreshRoutes from "@/app/api/v1/social/inbox/refresh/openapi";
import socialLikeRoutes from "@/app/api/v1/social/items/[id]/like/openapi";
import socialReplyRoutes from "@/app/api/v1/social/items/[id]/reply/openapi";
import uploadRoutes from "@/app/api/v1/upload/openapi";
import uploadPresignRoutes from "@/app/api/v1/upload/presign/openapi";
import validationRoutes from "@/app/api/v1/validation/openapi";
import webhookRoute from "@/app/api/v1/webhooks/[id]/openapi";
import webhooksRoutes from "@/app/api/v1/webhooks/openapi";
import mcpRoutes from "@/app/mcp/openapi";

import type { OpenApiRoute } from "./helpers";

export const schedulerOpenApiRoutes: OpenApiRoute[] = [
  featureRoutes,
  openApiRoutes,
  authRoutes,
  cliAuthorizeRoutes,
  cliTokenRoutes,
  connectPlatformRoutes,
  connectCallbackRoutes,
  connectPendingRoutes,
  discordCallbackRoutes,
  connectDiscordRoutes,
  connectFarcasterRoutes,
  connectMatrixRoutes,
  connectNostrRoutes,
  connectDiscourseRoutes,
  connectLemmyRoutes,
  connectPeerTubeRoutes,
  connectMastodonRoutes,
  connectForemRoutes,
  connectHandoffRoutes,
  googleBusinessOpenRoutes,
  connectTelegramRoutes,
  internalDispatchRoutes,
  oauthAuthorizeRoutes,
  oauthRegisterRoutes,
  oauthRevokeRoutes,
  oauthTokenRoutes,
  oauthUserInfoRoutes,
  accountsRoutes,
  googleBusinessRoutes,
  accountRoutes,
  accountAvatarRoutes,
  accountBoardsRoutes,
  accountTikTokCreatorInfoRoutes,
  youtubeLibraryRoutes,
  youtubeVideoRoutes,
  apiKeyRoutes,
  apiKeyRoute,
  apiKeyRotateRoutes,
  postsRoutes,
  pabblyPostRoutes,
  postRoutes,
  postsCalendarRoutes,
  repostPostRoutes,
  reconcilePostRoutes,
  retryPostRoutes,
  postAnalyticsRoutes,
  analyticsSummaryRoutes,
  analyticsPostsRoutes,
  analyticsAccountsRoutes,
  analyticsRefreshRoutes,
  repostSettingsRoutes,
  postingSlotsRoutes,
  socialQueryRoutes,
  socialRefreshRoutes,
  socialReplyRoutes,
  socialLikeRoutes,
  uploadRoutes,
  uploadPresignRoutes,
  validationRoutes,
  webhooksRoutes,
  webhookRoute,
  mcpRoutes,
];
