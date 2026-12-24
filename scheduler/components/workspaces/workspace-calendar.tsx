"use client";

import { useMemo, type ComponentProps } from "react";

import { Feature } from "@prisma/client";

import { PlannerCalendar } from "@/components/workspaces/calendar";
import { useAccounts } from "@/hooks/use-accounts";
import { useFeatures } from "@/hooks/use-features";
import { useScopedPostingSlots } from "@/hooks/use-scheduling";
import { computeSlotMarkerSet, scopesWithGeneral } from "@/lib/calendar-entries";

/**
 * Team workspace calendar with this workspace's posting slots.
 * Kept out of calendar.tsx because the embedded schedule widget renders
 * PlannerCalendar and must not import application hooks.
 */
export function WorkspaceCalendar({
  categoryFilter = null,
  ...props
}: ComponentProps<typeof PlannerCalendar> & { categoryFilter?: string | null }) {
  const { hasFeature } = useFeatures();
  const bigbang = hasFeature(Feature.BIGBANG);
  const { data } = useScopedPostingSlots(props.workspace.id, bigbang);
  const { data: accounts = [] } = useAccounts(props.workspace.id, bigbang);
  const slots = useMemo(
    () =>
      bigbang && data && props.create
        ? computeSlotMarkerSet({
            scopes: scopesWithGeneral(data.slots, data.scopes),
            categoryFilter,
            accounts: accounts.map((account) => ({ id: account.id, platform: account.platform })),
          })
        : undefined,
    [accounts, bigbang, categoryFilter, data, props.create],
  );
  return <PlannerCalendar {...props} slots={slots} />;
}
