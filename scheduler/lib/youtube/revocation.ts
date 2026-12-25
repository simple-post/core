import { createLogger, serializeError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getEncryptionProvider } from "@/lib/security/encryption";

const log = createLogger("youtube:revocation");
const MINUTE = 60_000;
// Stored tokens are authorized data. Give up inside the seven-day deletion limit.
const MAX_AGE = 6 * 24 * 60 * MINUTE;

async function revokeAtGoogle(token: string) {
  const response = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    body: new URLSearchParams({ token }),
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  // The user already removed access at Google, or the token expired.
  if (response.status === 400 && body?.error === "invalid_token") return;
  throw new Error(`Google token revocation failed with HTTP ${response.status}`);
}

/** Revokes queued YouTube tokens. Pass an account ID to handle one disconnect immediately. */
export async function revokeYouTubeTokens({ accountId, now = new Date() }: { accountId?: string; now?: Date } = {}) {
  const expired = await prisma.youTubeTokenRevocation.deleteMany({
    where: { createdAt: { lte: new Date(now.getTime() - MAX_AGE) } },
  });
  if (expired.count > 0) log.error({ count: expired.count }, "Deleted YouTube tokens that Google never let us revoke");

  const due = await prisma.youTubeTokenRevocation.findMany({
    // A fresh disconnect is always due, even if the database clock runs ahead.
    where: accountId ? { accountId } : { nextAttemptAt: { lte: now } },
    orderBy: { nextAttemptAt: "asc" },
    take: 20,
  });
  for (const job of due) {
    // Moving the next attempt claims the job and sets the retry delay in one write.
    const delay = Math.min(2 ** job.attempts * MINUTE, 6 * 60 * MINUTE);
    const claim = await prisma.youTubeTokenRevocation.updateMany({
      where: { accountId: job.accountId, nextAttemptAt: job.nextAttemptAt },
      data: { attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + delay) },
    });
    if (claim.count === 0) continue;
    try {
      // Google revokes the whole grant, not one token. Keep it while this user
      // still has the channel connected elsewhere or has already reconnected it.
      // Removing that last connection queues its own revocation.
      const inUse = await prisma.connectedAccount.findFirst({
        where: { platform: "youtube", userId: job.userId, platformAccountId: job.channelId },
        select: { id: true },
      });
      if (!inUse) await revokeAtGoogle(getEncryptionProvider().decrypt(job.token));
      await prisma.youTubeTokenRevocation.deleteMany({ where: { accountId: job.accountId } });
    } catch (error) {
      log.warn({ err: serializeError(error), accountId: job.accountId }, "YouTube token revocation will retry");
    }
  }
}
