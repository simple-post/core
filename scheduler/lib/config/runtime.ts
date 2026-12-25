import storage from "./storage.json";

// Only public settings belong here. The server selects a profile once per
// deployment. The browser receives its name from the root layout.
type Profile = "dev" | "prod";
type PublicProfiles = Record<Profile, Record<string, string>>;
const web: PublicProfiles = {
  dev: {
    ...storage.dev,
    PRICING_V2_ENABLED: "true",
    PHOTO_VIDEO_ENABLED: "true",
    NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS: "*",
    TIKTOK_CLIENT_KEY: "sbawif7b013dnnr3a5",
    YOUTUBE_CLIENT_ID: "991924206143-kt38lnkbepcv109nhjf9brvunta4is3g.apps.googleusercontent.com",
    FACEBOOK_CLIENT_ID: "1151205170264557",
    X_CLIENT_ID: "cmpOWXVKYk9hT0dGUno2Y2d4aTU6MTpjaQ",
    LINKEDIN_CLIENT_ID: "77p2yp9zm7f6kg",
    PINTEREST_CLIENT_ID: "1544364",
    INSTAGRAM_CLIENT_ID: "1458767782086183",
    THREADS_CLIENT_ID: "2145167062973162",
    BLUESKY_OAUTH_ISSUER: "https://bsky.social",
    NEXT_PUBLIC_APP_URL: "https://dev.simplepost.social",
    BLUESKY_CLIENT_ID: "https://dev.simplepost.social/oauth/client-metadata.json",
    STRIPE_STARTER_MONTHLY_PRICE_ID: "price_1UqXt8L3NYHFASWFBJgDSUOv",
    STRIPE_STARTER_YEARLY_PRICE_ID: "price_1UqXt9L3NYHFASWFHjdOAQNq",
    STRIPE_CREATOR_MONTHLY_PRICE_ID: "price_1UqXtAL3NYHFASWFjWWnWkyE",
    STRIPE_CREATOR_YEARLY_PRICE_ID: "price_1UqXtAL3NYHFASWFSUgCp50U",
    STRIPE_STUDIO_MONTHLY_PRICE_ID: "price_1UqXtBL3NYHFASWFNF6kHPNo",
    STRIPE_STUDIO_YEARLY_PRICE_ID: "price_1UqXtCL3NYHFASWF5tw2eaHW",
    STRIPE_AGENCY_MONTHLY_PRICE_ID: "price_1UqXtDL3NYHFASWFKIJxqjPk",
    STRIPE_AGENCY_YEARLY_PRICE_ID: "price_1UqXtEL3NYHFASWFudRybwUB",
    STRIPE_BILLING_PORTAL_CONFIGURATION_ID: "bpc_1Tn4iZL3NYHFASWFxlzTMGAr",
    STRIPE_ADVANCED_PRICE_ID: "price_1Tn4g2L3NYHFASWFEEKQhBWR",
    STRIPE_PRO_PRICE_ID: "price_1Tn4g3L3NYHFASWFR8WgTMCM",
    ENABLE_OPENAI_TEST_LOGIN: "true",
    STRIPE_BASIC_PRICE_ID: "price_1Tn4g2L3NYHFASWF3CwnWLfN",
    RESEND_FROM_ADDRESS: "Simple Post <auth@simplepost.dev>",
    GOOGLE_CLIENT_ID: "991924206143-kt38lnkbepcv109nhjf9brvunta4is3g.apps.googleusercontent.com",
    // Only accounts with ENGAGEMENT_ADVANCED are asked for the permissions behind these.
    SOCIAL_MENTION_PLATFORMS: "bluesky,threads,facebook,instagram",
    NATIVE_POST_HISTORY_OAUTH_SCOPES: "video.list",
    GLOBAL_FEATURES: "IMAGE_FITTING,PLUGIN_EXTENSIONS",
    PARTNER_APP_ORIGIN: "https://dev.simple.photo",
  },
  prod: {
    ...storage.prod,
    PRICING_V2_ENABLED: "true",
    NEXT_PUBLIC_INSTAGRAM_FACEBOOK_LOGIN: "true",
    NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS:
      "x,youtube,instagram,facebook,tiktok,bluesky,threads,linkedin,pinterest,telegram",
    TIKTOK_CLIENT_KEY: "awvne28duqy3o7ud",
    YOUTUBE_CLIENT_ID: "555578778355-eqsn7hkpf0e9ms2bi3vsvtkmkbs36o9d.apps.googleusercontent.com",
    FACEBOOK_CLIENT_ID: "1151205170264557",
    RESEND_FROM_ADDRESS: "Simple Post <auth@simplepost.social>",
    X_CLIENT_ID: "Rl9VcElLcjFjTDhwdm5jbi0yaS06MTpjaQ",
    GOOGLE_CLIENT_ID: "555578778355-eqsn7hkpf0e9ms2bi3vsvtkmkbs36o9d.apps.googleusercontent.com",
    LINKEDIN_CLIENT_ID: "77p2yp9zm7f6kg",
    PINTEREST_CLIENT_ID: "1544364",
    INSTAGRAM_CLIENT_ID: "1458767782086183",
    THREADS_CLIENT_ID: "2145167062973162",
    BLUESKY_OAUTH_ISSUER: "https://bsky.social",
    ENABLE_OPENAI_TEST_LOGIN: "true",
    NEXT_PUBLIC_APP_URL: "https://app.simplepost.social",
    STRIPE_STARTER_MONTHLY_PRICE_ID: "price_1UqXoQLx66IN718sKKYD8A24",
    STRIPE_STARTER_YEARLY_PRICE_ID: "price_1UqXolLx66IN718sWgGbBWyv",
    STRIPE_CREATOR_MONTHLY_PRICE_ID: "price_1UqXotLx66IN718sCB7dCDf0",
    STRIPE_CREATOR_YEARLY_PRICE_ID: "price_1UqXoxLx66IN718swYrmTe6a",
    STRIPE_STUDIO_MONTHLY_PRICE_ID: "price_1UqXp1Lx66IN718s6TJyw877",
    STRIPE_STUDIO_YEARLY_PRICE_ID: "price_1UqXp3Lx66IN718sFcXRecoY",
    STRIPE_AGENCY_MONTHLY_PRICE_ID: "price_1UqXp7Lx66IN718selrc25gH",
    STRIPE_AGENCY_YEARLY_PRICE_ID: "price_1UqXpBLx66IN718sRTOKfSgV",
    STRIPE_BASIC_PRICE_ID: "price_1TndeULx66IN718slx22tN57",
    STRIPE_ADVANCED_PRICE_ID: "price_1TndeVLx66IN718sULtGN9mC",
    STRIPE_PRO_PRICE_ID: "price_1TndeWLx66IN718seE8PcnsR",
    BLUESKY_CLIENT_ID: "https://app.simplepost.social/oauth/client-metadata.json",
    // Only accounts with ENGAGEMENT_ADVANCED are asked for the permissions behind these.
    SOCIAL_MENTION_PLATFORMS: "bluesky,threads,facebook,instagram",
    NATIVE_POST_HISTORY_OAUTH_SCOPES: "video.list",
    // Stays off until INSTAGRAM_WEBHOOK_VERIFY_TOKEN is in the secret bundle.
    INSTAGRAM_STORY_REPLIES: "true",
    GLOBAL_FEATURES: "IMAGE_FITTING,PLUGIN_EXTENSIONS",
  },
};

export function selectedProfile(): Profile | undefined {
  const name = typeof document === "undefined" ? process.env.APP_ENV : document.documentElement.dataset.appEnv;
  if (!name) return undefined; // Next build, local development and unit tests
  if (name !== "dev" && name !== "prod") throw new Error("Invalid APP_ENV");
  return name;
}

function read(key: string) {
  if (key === "NODE_ENV") return process.env.NODE_ENV;
  const name = selectedProfile();
  if (name) {
    const profile = web[name];
    if (Object.hasOwn(profile, key)) return profile[key];
  }
  // Next.js only inlines static public variable references in the local browser bundle.
  if (
    typeof window !== "undefined" &&
    process.env.NODE_ENV === "development" &&
    key === "NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS"
  ) {
    return process.env.NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS;
  }
  if (typeof window !== "undefined" && process.env.NODE_ENV === "production") return undefined;
  return process.env[key];
}

export const appSettings: Readonly<Record<string, string | undefined>> = new Proxy(
  {},
  { get: (_, key) => (typeof key === "string" ? read(key) : undefined) },
);
