"use client";

import { Check } from "lucide-react";

import { categoryColorHex } from "@/components/scheduling/category-dot";
import { CATEGORY_COLORS, type CategoryColor } from "@/lib/categories/constants";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

function colorName(copy: SourceCopy, color: CategoryColor): string {
  switch (color) {
    case "slate": {
      return copy("Slate");
    }
    case "red": {
      return copy("Red");
    }
    case "orange": {
      return copy("Orange");
    }
    case "amber": {
      return copy("Amber");
    }
    case "green": {
      return copy("Green");
    }
    case "teal": {
      return copy("Teal");
    }
    case "blue": {
      return copy("Blue");
    }
    case "indigo": {
      return copy("Indigo");
    }
    case "violet": {
      return copy("Violet");
    }
    case "pink": {
      return copy("Pink");
    }
  }
}

export function CategoryColorPicker({
  value,
  onChange,
  disabled,
}: {
  value: CategoryColor;
  onChange: (color: CategoryColor) => void;
  disabled?: boolean;
}) {
  const { copy } = useUiCopy();
  return (
    <div role="radiogroup" aria-label={copy("Category color")} className="flex flex-wrap items-center gap-1.5">
      {CATEGORY_COLORS.map((color) => {
        const selected = color === value;
        return (
          <button
            key={color}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={colorName(copy, color)}
            title={colorName(copy, color)}
            disabled={disabled}
            onClick={() => onChange(color)}
            style={{ backgroundColor: categoryColorHex(color) }}
            className={cn(
              "flex size-6 items-center justify-center rounded-full border-2 border-transparent text-white outline-none transition-transform focus-visible:ring-[3px] focus-visible:ring-primary/40 disabled:opacity-50",
              selected ? "scale-110 border-foreground/70" : "hover:scale-110",
            )}>
            {selected ? <Check className="size-3.5" aria-hidden /> : null}
          </button>
        );
      })}
    </div>
  );
}
