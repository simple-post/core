import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

import { appSettings } from "@/lib/config/runtime";

export const authClient = createAuthClient({
  baseURL:
    appSettings.NEXT_PUBLIC_APP_URL ||
    (process.env.NODE_ENV === "development" && typeof window !== "undefined"
      ? window.location.origin
      : "http://localhost:3000"),
  plugins: [emailOTPClient()],
});

export const { signIn, signOut, signUp, useSession } = authClient;
