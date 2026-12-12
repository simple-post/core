"use client";

import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

interface WordPressFieldsProps {
  id: string;
  title: string;
  titleLimit?: number;
  tags: string[];
  onChange: (key: "title" | "tags", value: string | string[] | undefined) => void;
}

export function WordPressFields({ id, title, tags, onChange, titleLimit = 200 }: WordPressFieldsProps) {
  const { copy } = useUiCopy();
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
          maxLength={titleLimit}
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
    </div>
  );
}
