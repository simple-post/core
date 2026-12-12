"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export function LemmyOptions({
  id,
  options = {},
  update,
}: {
  id: string;
  options?: Record<string, unknown>;
  update: (key: string, value: string | boolean | undefined) => void;
}) {
  const { copy } = useUiCopy();
  const fields = [
    { key: "title", label: copy("Article title (optional)"), placeholder: copy("My article title"), limit: 200 },
    { key: "link", label: copy("Destination Link (optional)"), placeholder: "https://example.com", limit: 2000 },
    {
      key: "altText",
      label: copy("Alt Text (optional)"),
      placeholder: copy("Describe the image for accessibility"),
      limit: 1500,
    },
  ];
  return (
    <div className="space-y-3">
      {fields.map(({ key, label, placeholder, limit }) => (
        <div key={key}>
          <Label htmlFor={id + "-lemmy-" + key}>{label}</Label>
          <Input
            id={id + "-lemmy-" + key}
            className="mt-1"
            type={key === "link" ? "url" : "text"}
            maxLength={limit}
            placeholder={placeholder}
            value={typeof options[key] === "string" ? String(options[key]) : ""}
            onChange={(event) => update(key, event.target.value || undefined)}
          />
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Checkbox
          id={id + "-lemmy-sensitive"}
          checked={options.sensitive === true}
          onCheckedChange={(value) => update("sensitive", value === true)}
        />
        <Label htmlFor={id + "-lemmy-sensitive"}>NSFW</Label>
      </div>
    </div>
  );
}
