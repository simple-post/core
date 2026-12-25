import { getMentionLookupCapabilities } from "@/lib/accounts/mention-lookup-capabilities";

const facebook = { platform: "facebook", platformAccountId: "1", scope: null, tokenMetadata: null };

afterEach(() => jest.restoreAllMocks());

it("finds the hosted Facebook app ID in the deployment profile", () => {
  const { FACEBOOK_CLIENT_ID: _id, ...rest } = process.env;
  const hosted = { ...rest, APP_ENV: "dev", FACEBOOK_PAGE_SEARCH: "true", FACEBOOK_CLIENT_SECRET: "test-secret" };
  jest.replaceProperty(process, "env", hosted);
  expect(getMentionLookupCapabilities(facebook)).toEqual({ canSearchFacebookPages: true });
  jest.replaceProperty(process, "env", { ...hosted, FACEBOOK_PAGE_SEARCH: "false" });
  expect(getMentionLookupCapabilities(facebook)).toEqual({ canSearchFacebookPages: false });
});
