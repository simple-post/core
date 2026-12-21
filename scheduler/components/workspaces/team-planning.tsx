import { DateTimeField } from "@/components/schedule-date-time-picker";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import type { Workspace } from "./types";

export function TeamPlanning({
  members,
  ownerId,
  dueAt,
  onOwnerChange,
  onDeadlineChange,
}: {
  members: Workspace["members"];
  ownerId: string | null;
  dueAt: string;
  onOwnerChange: (id: string | null) => void;
  onDeadlineChange: (value: string) => void;
}) {
  const { copy } = useUiCopy();
  return (
    <section className="@container space-y-4">
      <h2 className="text-sm font-semibold">{copy("Team planning")}</h2>
      <div className="grid items-start gap-4 @min-[36rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Label className="min-w-0 flex-col items-stretch leading-5">
          {copy("Owner")}
          <NativeSelect
            className="h-14 w-full"
            value={ownerId ?? ""}
            onChange={(event) => onOwnerChange(event.target.value || null)}>
            <option value="">{copy("Unassigned")}</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.user.name.trim() || m.user.email}
              </option>
            ))}
          </NativeSelect>
        </Label>
        <DateTimeField
          clearable
          allowPast
          className="min-w-0 space-y-2"
          triggerClassName="h-14 bg-input px-3"
          label={copy("Internal deadline")}
          value={dueAt}
          onChange={onDeadlineChange}
        />
      </div>
    </section>
  );
}
