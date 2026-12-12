import { resolveWordPressSite } from "@simple-post/sdk";

import { OAuthAccountProvider, type OAuthProviderDependencies } from "./oauth.js";

export class WordPressAuthProvider extends OAuthAccountProvider {
  public constructor(dependencies?: OAuthProviderDependencies) {
    super(
      "wordpress",
      {
        async completeLogin({ tokenSet }) {
          const { siteId, username, displayName } = await resolveWordPressSite(tokenSet.accessToken, tokenSet.raw);
          return { userId: siteId, username, displayName };
        },
      },
      dependencies,
    );
  }
}
