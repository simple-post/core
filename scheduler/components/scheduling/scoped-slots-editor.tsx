"use client";

import { useState } from "react";

import { toast } from "sonner";

import { PlatformIconBadge } from "@/components/platform-icons";
import { createSlotRows, SlotEditor, type PostingSlotRow } from "@/components/posting-slots-settings";
import { Button } from "@/components/ui/button";
import { getPlatformName } from "@/components/visual/platforms";
import { useAccounts } from "@/hooks/use-accounts";
import { useCategories, useUpdateScopedPostingSlots, type PostingSlotScopeConfig } from "@/hooks/use-scheduling";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { CategoryDot } from "./category-dot";

// Include the old scopes so moving or removing their last row clears them.
export function changedScopes(saved: PostingSlotScopeConfig[], rows: PostingSlotRow[]) {
  const groups: PostingSlotScopeConfig[] = saved.map(({ accountId, categoryId }) => ({
    accountId,
    categoryId,
    slots: [],
  }));
  for (const { accountId = null, categoryId = null, time, weekdays } of rows) {
    let group = groups.find((g) => g.accountId === accountId && g.categoryId === categoryId);
    if (!group) {
      group = { accountId, categoryId, slots: [] };
      groups.push(group);
    }
    group.slots.push({ time, weekdays });
  }
  return groups.filter((group, i) => JSON.stringify(group.slots) !== JSON.stringify(saved[i]?.slots));
}

export function ScopedSlotsEditor({
  workspaceId,
  canEdit,
  advanced,
  scopes,
}: {
  workspaceId: string | null;
  canEdit: boolean;
  advanced: boolean;
  scopes: PostingSlotScopeConfig[];
}) {
  const { copy } = useUiCopy();
  const { data: accounts = [] } = useAccounts(workspaceId, advanced);
  const { data: categories = [] } = useCategories(workspaceId, advanced);
  const update = useUpdateScopedPostingSlots();
  const [rows, setRows] = useState<PostingSlotRow[]>(() =>
    scopes.flatMap(({ accountId, categoryId, slots }) =>
      createSlotRows(slots).map((row) => ({ ...row, accountId, categoryId })),
    ),
  );
  const changes = changedScopes(scopes, rows);
  const emptyDays = rows.some((row) => row.weekdays.length === 0);
  const disabled = !canEdit || update.isPending;
  const save = async () => {
    try {
      await update.mutateAsync({ workspaceId, changes, advanced });
      toast.success(copy("Posting slots saved"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy("Failed to update posting slots"));
    }
  };
  const selectStyle = "min-w-0 flex-1 truncate bg-transparent text-xs disabled:opacity-70";
  return (
    <div>
      <SlotEditor
        slots={rows}
        scopeLabel={
          advanced
            ? (row) => {
                const account = accounts.find((a) => a.id === row.accountId);
                return [
                  account
                    ? [account.displayName || account.username, getPlatformName(account.platform)]
                        .filter(Boolean)
                        .join(" · ")
                    : row.accountId
                      ? copy("Disconnected account")
                      : copy("All accounts"),
                  categories.find((c) => c.id === row.categoryId)?.name ?? copy("All categories"),
                ].join(" · ");
              }
            : undefined
        }
        onChange={setRows}
        disabled={disabled}
        actions={
          canEdit && (
            <>
              <Button
                type="button"
                size="sm"
                disabled={disabled || emptyDays || changes.length === 0}
                onClick={() => void save()}>
                {update.isPending ? copy("Saving...") : copy("Save slots")}
              </Button>
              {changes.length > 0 && !update.isPending && (
                <span role="status" className="text-xs text-muted-foreground">
                  {copy("Unsaved changes")}
                </span>
              )}
            </>
          )
        }
        scope={
          advanced
            ? (row, patch) => {
                const account = accounts.find((a) => a.id === row.accountId);
                const category = categories.find((c) => c.id === row.categoryId);
                return (
                  <div className="@xl:w-36">
                    <label className="flex items-center gap-1">
                      {account && (
                        <PlatformIconBadge platform={account.platform} className="size-4" iconClassName="text-[10px]" />
                      )}
                      <select
                        aria-label={copy("Account")}
                        className={selectStyle}
                        disabled={disabled}
                        value={row.accountId ?? ""}
                        onChange={(e) => patch({ accountId: e.target.value || null })}>
                        <option value="">{copy("All accounts")}</option>
                        {row.accountId && !account && (
                          <option value={row.accountId}>{copy("Disconnected account")}</option>
                        )}
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.displayName || a.username || getPlatformName(a.platform)} · {getPlatformName(a.platform)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {(categories.length > 0 || row.categoryId) && (
                      <label className="flex items-center gap-1 text-muted-foreground">
                        {category && <CategoryDot color={category.color} />}
                        <select
                          aria-label={copy("Category")}
                          className={selectStyle}
                          disabled={disabled}
                          value={row.categoryId ?? ""}
                          onChange={(e) => patch({ categoryId: e.target.value || null })}>
                          <option value="">{copy("All categories")}</option>
                          {categories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                );
              }
            : undefined
        }
      />
      {emptyDays && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {copy("Select at least one day for each slot.")}
        </p>
      )}
    </div>
  );
}
