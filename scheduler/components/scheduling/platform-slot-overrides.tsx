"use client";

import { useMemo, useState } from "react";

import { PlatformIconBadge } from "@/components/platform-icons";
import { ScopedSlotsEditor } from "@/components/scheduling/scoped-slots-editor";
import { NativeSelect } from "@/components/ui/native-select";
import { getPlatformName, normalizePlatformId } from "@/components/visual/platforms";
import { useAccounts } from "@/hooks/use-accounts";
import type { PostingSlotScopeConfig } from "@/hooks/use-scheduling";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

/**
 * Platform-specific slot overrides for one parent scope: the workspace
 * (categoryId null) or one category. Each override edits its own slots; an
 * empty override inherits, so removing one clears its slots.
 */
export function PlatformSlotOverrides({
  workspaceId,
  categoryId = null,
  scopes,
  canEdit,
}: {
  workspaceId: string | null;
  categoryId?: string | null;
  scopes: PostingSlotScopeConfig[];
  canEdit: boolean;
}) {
  const { copy } = useUiCopy();
  const { data: accounts = [] } = useAccounts(workspaceId);
  // Overrides added in the UI that have no saved slots yet.
  const [pending, setPending] = useState<string[]>([]);

  const saved = useMemo(
    () => scopes.filter((scope) => scope.categoryId === categoryId && scope.platform !== null),
    [categoryId, scopes],
  );
  const shown = useMemo(
    () => [...new Set([...saved.map((scope) => scope.platform as string), ...pending])],
    [pending, saved],
  );
  const addable = useMemo(
    () =>
      [...new Set(accounts.map((account) => normalizePlatformId(account.platform)))].filter(
        (platform) => !shown.includes(platform),
      ),
    [accounts, shown],
  );
  const dismiss = (platform: string) => setPending((current) => current.filter((candidate) => candidate !== platform));

  return (
    <div className="space-y-3">
      {shown.length === 0 && !canEdit ? (
        <p className="text-sm text-muted-foreground">{copy("No platform-specific slots.")}</p>
      ) : null}
      {shown.map((platform) => (
        <div key={platform} className="rounded-lg border border-border bg-background/40 p-3">
          <div className="mb-3 flex items-center gap-2">
            <PlatformIconBadge platform={platform} className="size-6" iconClassName="text-[11px]" />
            <h4 className="text-sm font-medium text-foreground">{getPlatformName(platform)}</h4>
          </div>
          <ScopedSlotsEditor
            workspaceId={workspaceId}
            categoryId={categoryId}
            platform={platform}
            saved={saved.find((scope) => scope.platform === platform)?.slots ?? []}
            canEdit={canEdit}
            removeLabel={copy("Remove override")}
            onRemoved={() => dismiss(platform)}
            onSaved={(slots) => {
              if (slots.length > 0) dismiss(platform);
            }}
          />
        </div>
      ))}
      {canEdit ? (
        addable.length > 0 ? (
          <NativeSelect
            aria-label={copy("Add a platform override")}
            value=""
            className="h-9"
            onChange={(event) => {
              const platform = event.target.value;
              if (platform) setPending((current) => [...current, platform]);
            }}>
            <option value="">{copy("Add override for a platform…")}</option>
            {addable.map((platform) => (
              <option key={platform} value={platform}>
                {getPlatformName(platform)}
              </option>
            ))}
          </NativeSelect>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">{copy("Connect an account to add platform-specific slots.")}</p>
        ) : null
      ) : null}
    </div>
  );
}
