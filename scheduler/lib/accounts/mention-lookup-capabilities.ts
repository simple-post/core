import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { appSettings } from "@/lib/config/runtime";
import type { ConnectedAccount } from "@/types";

type LookupAccount = Pick<ConnectedAccount, "platform" | "platformAccountId" | "scope" | "tokenMetadata">;

export function getXMentionLookupMonthlyLimit() {
  const configured = appSettings.X_MENTION_LOOKUP_MONTHLY_LIMIT ?? "100";
  const limit = Number(configured);
  return /^\d+$/.test(configured) && Number.isSafeInteger(limit) && limit <= 2_147_483_647 ? limit : null;
}

export function hasXMentionLookupScope(scope: string | null | undefined) {
  // Older connections may predate storage of granted scopes. X still validates their token.
  if (!scope?.trim()) return true;
  const grants = scope.split(/[\s,]+/);
  return grants.includes("users.read") && grants.includes("tweet.read");
}

export function getMentionLookupCapabilities(account: LookupAccount, canEdit = true) {
  const live = !isPreviewOnlyTokenMetadata(account.tokenMetadata);
  const scopes = new Set(account.scope?.split(/[ ,]+/));
  switch (account.platform) {
    case "twitter":
    case "x": {
      return {
        canLookupXUsers:
          live && canEdit && hasXMentionLookupScope(account.scope) && (getXMentionLookupMonthlyLimit() ?? 0) > 0,
      };
    }
    case "linkedin": {
      return {
        canSearchMentionFollowers:
          live &&
          appSettings.LINKEDIN_MENTION_LOOKUP === "true" &&
          /^urn:li:organization:\d+$/.test(account.platformAccountId) &&
          scopes.has("r_organization_followers"),
      };
    }
    case "facebook": {
      return {
        canSearchFacebookPages:
          live &&
          appSettings.FACEBOOK_PAGE_SEARCH === "true" &&
          Boolean(appSettings.FACEBOOK_CLIENT_ID && appSettings.FACEBOOK_CLIENT_SECRET),
      };
    }
    case "instagram": {
      const metadata = account.tokenMetadata;
      return {
        canLookupInstagramHandles:
          live &&
          usesInstagramFacebookLogin(metadata) &&
          scopes.has("instagram_basic") &&
          scopes.has("instagram_manage_insights"),
      };
    }
    default: {
      return {};
    }
  }
}
