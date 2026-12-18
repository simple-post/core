"use client";

import { useEffect, useRef, useState } from "react";

import { toast } from "sonner";

import { createSlotRows, slotRowsToConfig, SlotEditor, type PostingSlotRow } from "@/components/posting-slots-settings";
import { Button } from "@/components/ui/button";
import { useUpdateScopedPostingSlots } from "@/hooks/use-scheduling";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { PostingSlotConfig } from "@/lib/posting-slots/occurrences";

export function slotsEqual(a: PostingSlotConfig[], b: PostingSlotConfig[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Edits the slots of one scope (workspace, optional category, optional
 * account) and saves them with their own Save button. Saving an empty list
 * clears the scope, which makes it inherit from the next broader one.
 */
export function ScopedSlotsEditor({
  workspaceId,
  categoryId = null,
  accountId = null,
  saved,
  canEdit,
  removeLabel,
  onRemoved,
  onSaved,
}: {
  workspaceId: string | null;
  categoryId?: string | null;
  accountId?: string | null;
  saved: PostingSlotConfig[];
  canEdit: boolean;
  /** When set, shows a button that clears the scope's slots (an override goes back to inheriting). */
  removeLabel?: string;
  onRemoved?: () => void;
  onSaved?: (slots: PostingSlotConfig[]) => void;
}) {
  const { copy } = useUiCopy();
  const update = useUpdateScopedPostingSlots();
  const [rows, setRows] = useState<PostingSlotRow[]>(() => createSlotRows(saved));
  const savedKey = JSON.stringify(saved);
  const syncedKey = useRef(savedKey);

  // Follow the server when the saved slots change (after a save, or from another tab).
  useEffect(() => {
    if (syncedKey.current === savedKey) return;
    syncedKey.current = savedKey;
    setRows(createSlotRows(saved));
  }, [saved, savedKey]);

  const current = slotRowsToConfig(rows);
  const dirty = !slotsEqual(current, saved);

  const save = async (slots: PostingSlotConfig[], message: string, afterSave?: () => void) => {
    try {
      const result = await update.mutateAsync({ workspaceId, accountId, categoryId, slots });
      syncedKey.current = JSON.stringify(result.slots);
      setRows(createSlotRows(result.slots));
      onSaved?.(result.slots);
      afterSave?.();
      toast.success(message);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy("Failed to update posting slots"));
    }
  };

  return (
    <div className="space-y-3">
      <SlotEditor slots={rows} onChange={setRows} disabled={!canEdit || update.isPending} />
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            disabled={!dirty || update.isPending}
            onClick={() => void save(current, copy("Posting slots saved"))}>
            {update.isPending ? copy("Saving...") : copy("Save slots")}
          </Button>
          {removeLabel ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={update.isPending}
              className="text-muted-foreground hover:text-destructive"
              onClick={() => void save([], copy("Slots removed"), onRemoved)}>
              {removeLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
