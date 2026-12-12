"use client";

import type { ComponentProps } from "react";

import { WordPressFields } from "@/features/platform-options/wordpress-fields";
import { useUiTranslation } from "@/lib/i18n/client";

export function HiveFields(props: ComponentProps<typeof WordPressFields>) {
  const { t } = useUiTranslation();
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("hivePublic")}</p>
      <WordPressFields {...props} titleLimit={255} />
    </div>
  );
}
