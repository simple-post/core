"use client";

import { CategoriesSettings } from "@/components/scheduling/categories-settings";
import { SchedulingCard } from "@/components/scheduling/scheduling-card";
import { ScopedSlotsEditor } from "@/components/scheduling/scoped-slots-editor";
import { SlotTimeZone } from "@/components/scheduling/slot-time-zone";
import { useScopedPostingSlots } from "@/hooks/use-scheduling";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export function SchedulingSettings({
  workspaceId,
  canEdit,
  advanced,
}: {
  workspaceId: string | null;
  canEdit: boolean;
  advanced: boolean;
}) {
  const { copy } = useUiCopy();
  const { data, isLoading, error } = useScopedPostingSlots(workspaceId);
  const scopes = advanced ? (data?.scopes ?? []) : [{ accountId: null, categoryId: null, slots: data?.slots ?? [] }];
  const status = isLoading ? (
    <p className="text-sm text-muted-foreground">{copy("Loading posting slots…")}</p>
  ) : error ? (
    <p role="alert" className="text-sm text-destructive">
      {error.message}
    </p>
  ) : null;

  return (
    <>
      <SchedulingCard
        id="posting-slots"
        title={copy("Posting slots")}
        description={
          canEdit
            ? copy('Weekly times that "next slot" scheduling uses for this workspace.')
            : copy('Weekly times that "next slot" scheduling uses for this workspace. Only admins can change them.')
        }>
        <SlotTimeZone />
        {status ?? (
          <ScopedSlotsEditor
            key={JSON.stringify([workspaceId, scopes])}
            workspaceId={workspaceId}
            scopes={scopes}
            advanced={advanced}
            canEdit={canEdit}
          />
        )}
      </SchedulingCard>
      {advanced && (
        <SchedulingCard
          id="categories"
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
      )}
    </>
  );
}
