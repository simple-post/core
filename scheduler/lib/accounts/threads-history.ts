import { createHash } from "node:crypto";

import { Prisma, type ConnectedAccount } from "@prisma/client";

type Identity = Pick<ConnectedAccount, "id" | "userId" | "workspaceId" | "platform" | "platformAccountId">;

// OAuth verifies the provider ID. Never match an old publication by a reusable handle.
function identityKey(account: Identity) {
  return createHash("sha256")
    .update(JSON.stringify([account.userId, account.workspaceId, account.platform, account.platformAccountId]))
    .digest("hex");
}

// Only finished personal publications. A reconnect must never re-enable a scheduled action.
function eligible(account: Identity, oldId: Prisma.Sql) {
  return Prisma.sql`p."userId"=${account.userId} AND p."workspaceReviewId" IS NULL
    AND p."importedNativeAccountId" IS NULL AND p.status='published' AND p."publishedAt" IS NOT NULL
    AND p."firstCommentStatus" NOT IN ('scheduled','pending') AND p."repostStatus" NOT IN ('scheduled','pending')
    AND p."accountResults"->${oldId}->>'accountId'=${oldId}
    AND p."accountResults"->${oldId}->>'platform'='threads'
    AND p."accountResults"->${oldId}->'success'='true'::jsonb
    AND p."accountResults"->${oldId}->>'postId' ~ '^[1-9][0-9]*$'`;
}

export async function rememberThreadsHistory(tx: Prisma.TransactionClient, account: Identity) {
  if (account.platform !== "threads" || account.workspaceId !== null) return;
  await tx.$executeRaw`
    INSERT INTO detached_threads_delivery ("postId", "accountId", "identityKey")
    SELECT p.id, a."A", ${identityKey(account)}
    FROM "_ConnectedAccountToPost" a JOIN post p ON p.id=a."B"
    WHERE a."A"=${account.id} AND ${eligible(account, Prisma.sql`a."A"`)}
    ON CONFLICT DO NOTHING`;
}

// Preserve other destinations, including their settings and their publish receipts.
function moveKey(column: Prisma.Sql, id: string, receipt = false) {
  const value = receipt
    ? Prisma.sql`(${column}->d."accountId") || jsonb_build_object('accountId',${id}::text)`
    : Prisma.sql`${column}->d."accountId"`;
  return Prisma.sql`CASE WHEN jsonb_typeof(${column})='object' AND ${column} ? d."accountId"
    THEN (${column} - d."accountId") || jsonb_build_object(${id}::text,${value})
    ELSE ${column} END`;
}

export async function restoreThreadsHistory(tx: Prisma.TransactionClient, account: Identity) {
  if (account.platform !== "threads" || account.workspaceId !== null) return;
  const { id } = account;
  // The account is newly created in this transaction. Consume only matching links
  // and give the normal analytics worker fresh targets without making API calls here.
  const restored = await tx.$queryRaw<{ postId: string; nativeId: string; publishedAt: Date }[]>`
    WITH moved AS (
      UPDATE post p SET
        "accountResults"=${moveKey(Prisma.sql`p."accountResults"`, id, true)},
        "accountOptions"=${moveKey(Prisma.sql`p."accountOptions"`, id)},
        "accountOverrides"=${moveKey(Prisma.sql`p."accountOverrides"`, id)},
        "threadResults"=${moveKey(Prisma.sql`p."threadResults"`, id)},
        "firstCommentResults"=${moveKey(Prisma.sql`p."firstCommentResults"`, id, true)},
        "repostResults"=${moveKey(Prisma.sql`p."repostResults"`, id, true)}
      FROM detached_threads_delivery d
      WHERE d."identityKey"=${identityKey(account)} AND d."postId"=p.id
        AND ${eligible(account, Prisma.sql`d."accountId"`)}
        AND NOT (p."accountResults" ? ${id})
      RETURNING p.id, p."publishedAt", p."accountResults"->${id}::text->>'postId' AS native, d."accountId"
    ), attached AS (
      INSERT INTO "_ConnectedAccountToPost" ("A","B") SELECT ${id}, id FROM moved
    ), consumed AS (
      DELETE FROM detached_threads_delivery d USING moved m
      WHERE d."postId"=m.id AND d."accountId"=m."accountId"
    )
    SELECT id AS "postId", native AS "nativeId", "publishedAt" FROM moved`;
  if (restored.length > 0) {
    await tx.postAnalytics.createMany({
      data: restored.map(({ postId, nativeId, publishedAt }) => ({
        postId,
        publishedAt,
        userId: account.userId,
        accountId: id,
        platform: "threads",
        sourcePostId: nativeId,
        platformPostId: nativeId,
      })),
    });
  }
}
