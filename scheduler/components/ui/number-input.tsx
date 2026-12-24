"use client";

import { useId, useState } from "react";

import { Input } from "@/components/ui/input";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

interface NumberInputProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  id?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}

/** Keep invalid input visible. Only valid whole numbers reach the draft. */
export function NumberInput({
  value,
  onChange,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  id,
  disabled,
  className,
  "aria-label": ariaLabel,
}: NumberInputProps) {
  const { copy } = useUiCopy();
  const errorId = useId();
  const [pending, setPending] = useState<{ base: number; text: string } | null>(null);
  const text = pending?.base === value ? pending.text : String(value);
  const parsed = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  const error =
    !Number.isSafeInteger(parsed) || parsed < min
      ? copy("Value must be at least {{minimum}}.", { minimum: min })
      : parsed > max
        ? copy("Value must be at most {{maximum}}.", { maximum: max })
        : "";
  return (
    <div className="min-w-0">
      <Input
        id={id}
        type="text"
        inputMode="numeric"
        aria-label={ariaLabel}
        aria-invalid={!!error}
        aria-describedby={error ? errorId : undefined}
        required
        ref={(input) => {
          input?.setCustomValidity(error);
        }}
        disabled={disabled}
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          const n = Number(next);
          if (/^\d+$/.test(next) && Number.isSafeInteger(n) && n >= min && n <= max) {
            setPending(null);
            onChange(n);
          } else setPending({ base: value, text: next });
        }}
        className={cn("text-center text-sm", className)}
      />
      {error && (
        <span id={errorId} role="alert" className="block text-xs text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
