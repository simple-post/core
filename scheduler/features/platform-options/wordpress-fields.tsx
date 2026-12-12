"use client";

import { useState } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

interface WordPressFieldsProps {
  id: string;
  title: string;
  tags: string[];
  bodyFormat?: "plain" | "markdown";
  onChange: (key: "title" | "tags" | "bodyFormat", value: string | string[] | undefined) => void;
}

export function WordPressFields({ id, title, tags, bodyFormat, onChange }: WordPressFieldsProps) {
  const { copy } = useUiCopy();
  const { t } = useUiTranslation();
  // Keep the trailing comma while the user is entering the next tag.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor={`${id}-wordpress-title`} className="text-sm text-muted-foreground">
          {copy("Article title (optional)")}
        </Label>
        <Input
          id={`${id}-wordpress-title`}
          maxLength={200}
          placeholder={copy("My article title")}
          value={title}
          onChange={(event) => onChange("title", event.target.value || undefined)}
          className="mt-1 border-border"
        />
      </div>
      <div>
        <Label htmlFor={`${id}-wordpress-tags`} className="text-sm text-muted-foreground">
          {copy("Tags (optional)")}
        </Label>
        <Input
          id={`${id}-wordpress-tags`}
          placeholder={copy("education, tutorial, howto (comma separated)")}
          value={draft ?? tags.join(", ")}
          onBlur={() => setDraft(null)}
          onChange={(event) => {
            setDraft(event.target.value);
            const next = event.target.value
              .split(",")
              .map((tag) => tag.trim())
              .filter(Boolean);
            onChange("tags", next.length > 0 ? next : undefined);
          }}
          className="mt-1 border-border"
        />
      </div>
      <div className="flex items-start gap-2">
        <Checkbox
          id={`${id}-wordpress-markdown`}
          className="mt-0.5"
          checked={bodyFormat === "markdown"}
          onCheckedChange={(checked) => onChange("bodyFormat", checked === true ? "markdown" : undefined)}
          aria-describedby={`${id}-wordpress-help`}
        />
        <div className="space-y-1">
          <Label htmlFor={`${id}-wordpress-markdown`}>{t("wordpressMarkdown")}</Label>
          <p id={`${id}-wordpress-help`} className="text-xs text-muted-foreground">
            {t("wordpressMarkdownHelp")}
          </p>
        </div>
      </div>
    </div>
  );
}
