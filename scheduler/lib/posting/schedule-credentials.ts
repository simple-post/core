import { getCredentialIssuesForPublishTime } from "@/lib/oauth/credential-health";

import { groupAccountsByPublishTime, type AccountScheduleRow } from "./account-schedules";

/** Credential problems for each account at its own publish time (one group when not staggered). */
export async function getCredentialIssuesForSchedule(params: {
  userId: string;
  accountIds: string[];
  rows: AccountScheduleRow[];
  scheduledFor: Date;
}) {
  const groups = await Promise.all(
    groupAccountsByPublishTime(params.accountIds, params.rows, params.scheduledFor).map((group) =>
      getCredentialIssuesForPublishTime({
        accountIds: group.accountIds,
        publishAt: group.publishAt,
        userId: params.userId,
      }),
    ),
  );
  return groups.flat();
}
