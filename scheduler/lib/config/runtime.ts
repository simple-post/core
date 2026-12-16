// Only public settings belong here. The server selects a profile once per
// deployment. The browser receives its name from the root layout.
type Profile = "dev" | "prod";
type PublicProfiles = Record<Profile, Record<string, string>>;
const web: PublicProfiles = {
  "dev": {
    "NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS": "*",
    "TIKTOK_CLIENT_KEY": "sbawif7b013dnnr3a5",
    "YOUTUBE_CLIENT_ID": "991924206143-kt38lnkbepcv109nhjf9brvunta4is3g.apps.googleusercontent.com",
    "FACEBOOK_CLIENT_ID": "1151205170264557",
    "S3_STORAGE_REGION": "auto",
    "S3_STORAGE_ENDPOINT": "https://8265dd369367ac25239c5eacbc46fdae.r2.cloudflarestorage.com",
    "S3_STORAGE_BUCKET": "simple-post-scheduler-dev",
    "X_CLIENT_ID": "cmpOWXVKYk9hT0dGUno2Y2d4aTU6MTpjaQ",
    "S3_STORAGE_BASE_URL": "https://files-dev.simplepost.dev",
    "LINKEDIN_CLIENT_ID": "77p2yp9zm7f6kg",
    "PINTEREST_CLIENT_ID": "1544364",
    "INSTAGRAM_CLIENT_ID": "1458767782086183",
    "THREADS_CLIENT_ID": "2145167062973162",
    "BLUESKY_OAUTH_ISSUER": "https://bsky.social",
    "NEXT_PUBLIC_APP_URL": "https://dev.simplepost.social",
    "BLUESKY_CLIENT_ID": "https://dev.simplepost.social/oauth/client-metadata.json",
    "STRIPE_BILLING_PORTAL_CONFIGURATION_ID": "bpc_1Tn4iZL3NYHFASWFxlzTMGAr",
    "STRIPE_ADVANCED_PRICE_ID": "price_1Tn4g2L3NYHFASWFEEKQhBWR",
    "STRIPE_PRO_PRICE_ID": "price_1Tn4g3L3NYHFASWFR8WgTMCM",
    "ENABLE_OPENAI_TEST_LOGIN": "true",
    "STRIPE_BASIC_PRICE_ID": "price_1Tn4g2L3NYHFASWF3CwnWLfN",
    "RESEND_FROM_ADDRESS": "Simple Post <auth@simplepost.dev>",
    "GOOGLE_CLIENT_ID": "991924206143-kt38lnkbepcv109nhjf9brvunta4is3g.apps.googleusercontent.com",
    "GLOBAL_FEATURES": "IMAGE_FITTING,PLUGIN_EXTENSIONS",
    "PARTNER_APP_ORIGIN": "https://dev.simple.photo"
  },
  "prod": {
    "NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS": "x,youtube,instagram,facebook,tiktok,bluesky,threads,linkedin,pinterest,telegram",
    "TIKTOK_CLIENT_KEY": "awvne28duqy3o7ud",
    "YOUTUBE_CLIENT_ID": "555578778355-eqsn7hkpf0e9ms2bi3vsvtkmkbs36o9d.apps.googleusercontent.com",
    "FACEBOOK_CLIENT_ID": "1151205170264557",
    "S3_STORAGE_REGION": "auto",
    "S3_STORAGE_BASE_URL": "https://files.simplepost.social",
    "S3_STORAGE_ENDPOINT": "https://8265dd369367ac25239c5eacbc46fdae.r2.cloudflarestorage.com",
    "S3_STORAGE_BUCKET": "simple-post-scheduler",
    "RESEND_FROM_ADDRESS": "Simple Post <auth@simplepost.social>",
    "X_CLIENT_ID": "Rl9VcElLcjFjTDhwdm5jbi0yaS06MTpjaQ",
    "GOOGLE_CLIENT_ID": "555578778355-eqsn7hkpf0e9ms2bi3vsvtkmkbs36o9d.apps.googleusercontent.com",
    "LINKEDIN_CLIENT_ID": "77p2yp9zm7f6kg",
    "PINTEREST_CLIENT_ID": "1544364",
    "INSTAGRAM_CLIENT_ID": "1458767782086183",
    "THREADS_CLIENT_ID": "2145167062973162",
    "BLUESKY_OAUTH_ISSUER": "https://bsky.social",
    "ENABLE_OPENAI_TEST_LOGIN": "true",
    "NEXT_PUBLIC_APP_URL": "https://app.simplepost.social",
    "STRIPE_BASIC_PRICE_ID": "price_1TndeULx66IN718slx22tN57",
    "STRIPE_ADVANCED_PRICE_ID": "price_1TndeVLx66IN718sULtGN9mC",
    "STRIPE_PRO_PRICE_ID": "price_1TndeWLx66IN718seE8PcnsR",
    "STRIPE_BILLING_PORTAL_CONFIGURATION_ID": "bpc_1TndeXLx66IN718sPB24aBnW",
    "BLUESKY_CLIENT_ID": "https://app.simplepost.social/oauth/client-metadata.json",
    "GLOBAL_FEATURES": "IMAGE_FITTING,PLUGIN_EXTENSIONS"
  }
};

export function selectedProfile(): Profile | undefined {
  const name = typeof document === "undefined"
    ? process.env.APP_ENV
    : document.documentElement.dataset.appEnv;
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
  if (typeof window !== "undefined" && process.env.NODE_ENV === "production") return undefined;
  return process.env[key];
}

export const appSettings: Readonly<Record<string, string | undefined>> =
  new Proxy({}, { get: (_, key) => typeof key === "string" ? read(key) : undefined });
