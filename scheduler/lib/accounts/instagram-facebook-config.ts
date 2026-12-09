import { getBoolean } from "@/lib/env";

// Existing Page connections can still publish and reconnect when this is off.
export function allowsNewInstagramFacebookConnections(): boolean {
  return getBoolean("NEXT_PUBLIC_INSTAGRAM_FACEBOOK_LOGIN");
}
