import { googleBusinessHandoffSchema, type GoogleBusinessHandoff } from "@simple-post/sdk/googlebusiness";
import { z } from "zod";

import { getAppBaseUrl } from "@/lib/mcp/config";
import { getEncryptionProvider, isEncryptedValue } from "@/lib/security/encryption";
import { BadRequestError } from "@/lib/utils/errors";

const envelope = z.strictObject({
  kind: z.literal("googlebusiness"),
  userId: z.string().min(1),
  expiresAt: z.number().int(),
  input: googleBusinessHandoffSchema,
});
export const googleBusinessLinkSchema = z.object({
  platform: z.literal("googlebusiness"),
  url: z.url(),
  expiresAt: z.iso.datetime(),
  requiresUserAction: z.literal(true),
});
export const googleBusinessTokenSchema = z.strictObject({
  code: z
    .string()
    .regex(/^[\w-]+$/)
    .max(24_000),
});

export function googleBusinessLink(userId: string, input: GoogleBusinessHandoff) {
  if (!process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID)
    throw new BadRequestError("Google Business Profile is not configured.");
  const expiresAt = Date.now() + 15 * 60 * 1000;
  const data = envelope.parse({ kind: "googlebusiness", userId, expiresAt, input });
  // Encrypted fragments stay out of request URLs. No database or link service.
  const code = Buffer.from(getEncryptionProvider().encrypt(JSON.stringify(data))).toString("base64url");
  if (code.length > 24_000) throw new BadRequestError("Shorten the update or URLs and try again.");
  return {
    platform: "googlebusiness" as const,
    url: getAppBaseUrl() + "/googlebusiness#" + code,
    expiresAt: new Date(expiresAt).toISOString(),
    requiresUserAction: true as const,
  };
}

export function googleBusinessDraft(userId: string, body: unknown) {
  try {
    const { code } = googleBusinessTokenSchema.parse(body);
    const encrypted = Buffer.from(code, "base64url").toString("utf8");
    if (isEncryptedValue(encrypted) && process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID) {
      const data = envelope.parse(JSON.parse(getEncryptionProvider().decrypt(encrypted)));
      if (data.userId === userId && data.expiresAt > Date.now()) return data.input;
    }
  } catch {
    // All invalid, mismatched and expired links return the same response.
  }
  throw new BadRequestError("Open a new Google Business Profile link using the same SimplePost account.");
}
