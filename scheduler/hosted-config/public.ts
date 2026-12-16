import profile from "./public.json";

// Public values only. Keep the release branch independent of build secrets.
export const hostedPublic: Record<string, string | undefined> = profile;
