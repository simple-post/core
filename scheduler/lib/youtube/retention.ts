import { prisma } from "@/lib/prisma";

// Full account closure is processed by support. Do not tie YouTube retention
// to that queue or to billing cleanup. The disconnect trigger purges receipts.
export async function purgeRequestedYouTubeData(now = new Date()) {
  await prisma.connectedAccount.deleteMany({
    where: {
      platform: "youtube",
      user: { deletionRequest: { requestedAt: { lte: new Date(now.getTime() - 24 * 60 * 60_000) } } },
    },
  });
}
