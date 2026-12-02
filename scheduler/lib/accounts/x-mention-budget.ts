import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/utils/errors";

const DEFAULT_MONTHLY_LIMIT = 100;

export async function reserveXMentionLookup(userId: string, units: number): Promise<void> {
  const configured = process.env.X_MENTION_LOOKUP_MONTHLY_LIMIT ?? String(DEFAULT_MONTHLY_LIMIT);
  const limit = Number(configured);
  if (!/^\d+$/.test(configured) || !Number.isSafeInteger(limit) || limit > 2_147_483_647)
    throw new ApiError("X account lookup is unavailable. Check X_MENTION_LOOKUP_MONTHLY_LIMIT.", 503);
  if (units !== 1 && units !== 5) throw new RangeError("Invalid X user lookup reservation.");

  // Reserve the largest possible result before the paid request. An ambiguous timeout can still be billed by X.
  const count =
    units > limit
      ? 0
      : await prisma.$executeRaw`
    INSERT INTO "x_mention_lookup_budget" ("userId", "month", "units")
    VALUES (${userId}, date_trunc('month', statement_timestamp() AT TIME ZONE 'UTC')::date, ${units})
    ON CONFLICT ("userId") DO UPDATE SET
      "month" = EXCLUDED."month",
      "units" = CASE WHEN "x_mention_lookup_budget"."month" < EXCLUDED."month"
                     THEN EXCLUDED."units" ELSE "x_mention_lookup_budget"."units" + EXCLUDED."units" END
    WHERE "x_mention_lookup_budget"."month" < EXCLUDED."month"
       OR ("x_mention_lookup_budget"."month" = EXCLUDED."month"
           AND "x_mention_lookup_budget"."units" <= ${limit} - EXCLUDED."units")
  `;
  if (count === 0)
    throw new ApiError(
      "This account owner's monthly X lookup allowance cannot cover this search.",
      429,
      "X_LOOKUP_LIMIT",
    );
}
