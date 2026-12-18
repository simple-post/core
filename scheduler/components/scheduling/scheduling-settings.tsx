"use client";

import { CalendarClock, Layers, Tags } from "lucide-react";

import { CategoriesSettings } from "@/components/scheduling/categories-settings";
import { AccountSlotOverrides } from "@/components/scheduling/platform-slot-overrides";
import { SchedulingCard } from "@/components/scheduling/scheduling-card";
import { ScopedSlotsEditor } from "@/components/scheduling/scoped-slots-editor";
import { useScopedPostingSlots } from "@/hooks/use-scheduling";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

/**
 * BIGBANG scheduling settings for one workspace: optionally the general slots
 * (the personal Settings page keeps its own shared-save section), platform
 * overrides and categories. Render only for users with the BIGBANG feature.
 */
export function SchedulingSettings({
  workspaceId,
  canEdit,
  variant,
  includeGeneral,
}: {
  workspaceId: string | null;
  canEdit: boolean;
  variant: "page" | "workspace";
  includeGeneral: boolean;
}) {
  const { copy } = useUiCopy();
  const { data, isLoading, error } = useScopedPostingSlots(workspaceId);
  const scopes = data?.scopes ?? [];
  const general = data?.slots ?? [];
  const status = isLoading ? (
    <p className="text-sm text-muted-foreground">{copy("Loading posting slots…")}</p>
  ) : error ? (
    <p role="alert" className="text-sm text-destructive">
      {error.message}
    </p>
  ) : null;
  const iconClass = "h-4 w-4 text-primary";

  return (
    <>
      {includeGeneral ? (
        <SchedulingCard
          id="posting-slots"
          variant={variant}
          icon={<CalendarClock className={iconClass} />}
          title={copy("Posting slots")}
          description={
            canEdit
              ? copy('Weekly times that "next slot" scheduling uses for this workspace.')
              : copy('Weekly times that "next slot" scheduling uses for this workspace. Only admins can change them.')
          }>
          {status ?? <ScopedSlotsEditor workspaceId={workspaceId} saved={general} canEdit={canEdit} />}
        </SchedulingCard>
      ) : null}
      <SchedulingCard
        id="account-slots"
        variant={variant}
        icon={<Layers className={iconClass} />}
        title={copy("Account-specific slots")}
        description={copy(
          "Give an account its own posting times. Accounts without an override use the general slots.",
        )}>
        {status ?? <AccountSlotOverrides workspaceId={workspaceId} scopes={scopes} canEdit={canEdit} />}
      </SchedulingCard>
      <SchedulingCard
        id="categories"
        variant={variant}
        icon={<Tags className={iconClass} />}
        title={copy("Categories")}
        description={copy(
          "Group posts by topic. A category can post at its own times, for every account or per account, and can be paused or shuffled.",
        )}>
        {isLoading || error ? (
          status
        ) : (
          <CategoriesSettings workspaceId={workspaceId} scopes={scopes} canEdit={canEdit} />
        )}
      </SchedulingCard>
    </>
  );
}
