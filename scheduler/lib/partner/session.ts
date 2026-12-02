import { auth } from "@/lib/auth/auth";
export const sessionFor = (headers: Headers) => auth.api.getSession({ headers });
