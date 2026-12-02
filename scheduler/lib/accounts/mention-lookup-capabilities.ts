import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import type { ConnectedAccount } from "@/types";

type LookupAccount = Pick<ConnectedAccount, "platform" | "platformAccountId" | "scope" | "tokenMetadata">;

export function getMentionLookupCapabilities(account: LookupAccount) {
  const live = !isPreviewOnlyTokenMetadata(account.tokenMetadata);
  const scopes = new Set(account.scope?.split(/[ ,]+/));
  switch (account.platform) {
    case "linkedin": {
      return {
        canSearchMentionFollowers:
          live &&
          process.env.LINKEDIN_MENTION_LOOKUP === "true" &&
          /^urn:li:organization:\d+$/.test(account.platformAccountId) &&
          scopes.has("r_organization_followers"),
      };
    }
    case "facebook": {
      return {
        canSearchFacebookPages:
          live &&
          process.env.FACEBOOK_PAGE_SEARCH === "true" &&
          Boolean(process.env.FACEBOOK_CLIENT_ID && process.env.FACEBOOK_CLIENT_SECRET),
      };
    }
    case "instagram": {
      const metadata = account.tokenMetadata;
      return {
        canLookupInstagramHandles:
          live &&
          !!metadata &&
          typeof metadata === "object" &&
          !Array.isArray(metadata) &&
          metadata.instagramLogin === "unified" &&
          scopes.has("instagram_basic") &&
          scopes.has("instagram_manage_insights"),
      };
    }
    default: {
      return {};
    }
  }
}
