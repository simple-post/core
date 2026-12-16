import { hostedPublic } from "../../hosted-config/public";
import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  baseURL: hostedPublic.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
  plugins: [emailOTPClient()],
});

export const { signIn, signOut, signUp, useSession } = authClient;
