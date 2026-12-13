import { assertPlanFeature } from "@/lib/billing/subscriptions";
import { env } from "@/lib/env";
import { getEncryptionProvider } from "@/lib/security/encryption";

import type { Prisma } from "@prisma/client";

export type Tx = Prisma.TransactionClient;
export const ownOrigin = () => new URL(env.NEXT_PUBLIC_APP_URL).origin;
export const checkKeyAccess = (userId: string) => assertPlanFeature(userId, "apiAccess", { action: "create_api_key" });
export const seal = (key: string) => getEncryptionProvider().encrypt(key);
export const open = (key: string) => getEncryptionProvider().decrypt(key);

export { prisma } from "@/lib/prisma";
export { generateApiKey, apiKeyRecord } from "@/lib/security/api-keys";
