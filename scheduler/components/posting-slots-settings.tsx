"use client";

import { useMemo, type ReactNode } from "react";

import { Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useUiTranslation } from "@/lib/i18n/client";
import { WEEKDAYS, type PostingSlotConfig } from "@/lib/posting-slots/occurrences";
import { cn } from "@/lib/utils";

// Suggested times for newly added rows, first unused one wins.
const SUGGESTED_TIMES = ["17:00", "09:00", "12:00", "15:00", "19:00", "21:00"];
const DEFAULT_NEW_SLOT_WEEKDAYS = [1, 2, 3, 4, 5]; // Mon-Fri

// A slot row being edited. The clientId only gives rows a stable identity in
// the table (React keys, no jumping while editing); it is stripped before
// saving and re-generated when the saved list loads.
export interface PostingSlotRow extends PostingSlotConfig {
  clientId: string;
  accountId?: string | null;
  categoryId?: string | null;
}

function createClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `slot-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function createSlotRows(slots: PostingSlotConfig[]): PostingSlotRow[] {
  return slots.map((slot) => ({ ...slot, clientId: createClientId() }));
}

function suggestNewSlotTime(slots: PostingSlotRow[]): string {
  const used = new Set(slots.map((slot) => slot.time));
  return SUGGESTED_TIMES.find((time) => !used.has(time)) ?? "17:00";
}

/**
 * The weekly slot table: one row per time with a checkbox per weekday. Shared
 * by the general slots, platform overrides and category slots.
 */
export function SlotEditor({
  slots,
  onChange,
  disabled,
  scope,
  scopeLabel,
  actions,
}: {
  /** Shown next to "Add time slot", e.g. the save button. */
  actions?: ReactNode;
  scopeLabel?: (row: PostingSlotRow) => string;
  scope?: (row: PostingSlotRow, update: (changes: Partial<PostingSlotRow>) => void) => ReactNode;
  slots: PostingSlotRow[];
  onChange: (slots: PostingSlotRow[]) => void;
  disabled: boolean;
}) {
  const { locale, t } = useUiTranslation();
  const weekdays = useMemo(() => {
    const short = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
    const long = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
    return WEEKDAYS.map(({ day }) => {
      const date = new Date(Date.UTC(2026, 0, 4 + day)); // January 4, 2026 was a Sunday.
      return { day, short: short.format(date), long: long.format(date) };
    });
  }, [locale]);
  const timeFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }),
    [locale],
  );
  const formatTime = (time: string) => {
    const date = new Date(`2026-01-04T${time}:00Z`);
    return Number.isNaN(date.getTime()) ? time : timeFormatter.format(date);
  };
  const updateSlot = (clientId: string, updates: Partial<PostingSlotRow>) => {
    onChange(slots.map((slot) => (slot.clientId === clientId ? { ...slot, ...updates } : slot)));
  };

  const toggleWeekday = (clientId: string, day: number, checked: boolean) => {
    const slot = slots.find((candidate) => candidate.clientId === clientId);
    if (!slot) return;

    const weekdays = checked ? [...slot.weekdays, day] : slot.weekdays.filter((d) => d !== day);
    updateSlot(clientId, { weekdays: [...new Set(weekdays)].sort((a, b) => a - b) });
  };

  const addSlot = () => {
    onChange([
      ...slots,
      { clientId: createClientId(), time: suggestNewSlotTime(slots), weekdays: DEFAULT_NEW_SLOT_WEEKDAYS },
    ]);
  };

  const removeSlot = (clientId: string) => {
    onChange(slots.filter((slot) => slot.clientId !== clientId));
  };

  return (
    <>
      {slots.length > 0 ? (
        // One line per slot where it fits; on phones each slot becomes a small card with its days below the time.
        <div className="@container">
          <table className="block w-full border-separate border-spacing-y-1 @xl:table">
            <thead className="hidden @xl:table-header-group">
              <tr>
                <th className="w-32 pb-1 text-start text-xs font-medium text-muted-foreground">{t("time")}</th>
                {scope && <th className="pb-1 text-start text-xs font-medium text-muted-foreground">{t("account")}</th>}
                {weekdays.map(({ day, short }) => (
                  <th key={day} className="pb-1 text-center text-xs font-medium text-muted-foreground">
                    {short}
                  </th>
                ))}
                <th className="w-9" aria-hidden="true" />
              </tr>
            </thead>
            <tbody className="block space-y-2 @xl:table-row-group">
              {slots.map((slot, index) => (
                <tr
                  key={slot.clientId}
                  className={cn(
                    "grid grid-cols-7 items-center gap-y-2 rounded-lg border border-border p-2 @xl:table-row",
                    slot.weekdays.length === 0 && "opacity-60",
                  )}>
                  <td className="col-span-4 pe-2">
                    <input
                      type="time"
                      dir="ltr"
                      aria-label={t("slotTime", { index: index + 1 })}
                      value={slot.time}
                      disabled={disabled}
                      onChange={(event) => {
                        if (event.target.value) updateSlot(slot.clientId, { time: event.target.value });
                      }}
                      className="h-8 w-28 rounded-md border border-border bg-input/60 px-2 text-sm font-medium tabular-nums text-foreground outline-none transition-colors focus:border-primary/40 focus:ring-[3px] focus:ring-primary/20 disabled:opacity-50 [color-scheme:dark] [&::-webkit-calendar-picker-indicator]:hidden"
                    />
                  </td>
                  {scope && (
                    <td className="order-2 col-span-7 px-1 @xl:px-0 @xl:pe-2">
                      {scope(slot, (changes) => updateSlot(slot.clientId, changes))}
                    </td>
                  )}
                  {weekdays.map(({ day, short, long }) => (
                    <td key={day} className="order-3 text-center">
                      <span aria-hidden className="mb-1 block truncate text-xs text-muted-foreground @xl:hidden">
                        {short}
                      </span>
                      <Checkbox
                        aria-label={t("slotDayAtTime", { day: long, time: formatTime(slot.time) })}
                        checked={slot.weekdays.includes(day)}
                        disabled={disabled}
                        onCheckedChange={(checked) => toggleWeekday(slot.clientId, day, checked === true)}
                      />
                    </td>
                  ))}
                  <td className="order-1 col-span-3 text-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={[t("removeSlotAtTime", { time: formatTime(slot.time) }), scopeLabel?.(slot)]
                        .filter(Boolean)
                        .join(" · ")}
                      disabled={disabled}
                      className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                      onClick={() => removeSlot(slot.clientId)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("noPostingSlots")}</p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          className="gap-2 text-muted-foreground"
          onClick={addSlot}>
          <Plus className="h-3.5 w-3.5" />
          {t("addTimeSlot")}
        </Button>
        {actions}
      </div>
    </>
  );
}
