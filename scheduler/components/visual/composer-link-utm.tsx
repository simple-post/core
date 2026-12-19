import { useId } from "react";

import { Info, Link2 } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { EMPTY_LINK_UTM_DRAFT, LINK_UTM_FIELDS, type LinkUtmDraft, type LinkUtmField } from "@/lib/link-utm/schema";

export function ComposerLinkUtm({ value, onChange }: { value: LinkUtmDraft; onChange: (value: LinkUtmDraft) => void }) {
  const { copy } = useUiCopy();
  const id = useId();
  const fields = value ?? EMPTY_LINK_UTM_DRAFT;
  const labels: Record<LinkUtmField, string> = {
    source: copy("Source"),
    medium: copy("Medium"),
    campaign: copy("Campaign"),
    content: copy("Content"),
    term: copy("Term"),
  };
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <div className="grid grid-cols-[1fr_auto] items-center gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Link2 className="h-4 w-4 shrink-0 text-primary" />
          <Label htmlFor={id} className="text-sm font-medium">
            {copy("Campaign links")}
          </Label>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={copy("About campaign links")}
                className="text-muted-foreground transition-colors hover:text-foreground">
                <Info className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{copy("Adds these parameters to links in this post.")}</TooltipContent>
          </Tooltip>
        </div>
        <Switch
          id={id}
          checked={value !== null}
          onCheckedChange={(checked) => onChange(checked ? { ...EMPTY_LINK_UTM_DRAFT } : null)}
        />
      </div>
      {value ? (
        <div className="mt-3 space-y-2">
          <Label className="block space-y-1 text-xs">
            {labels.campaign}
            <Input
              value={fields.campaign}
              maxLength={120}
              onChange={(e) => onChange({ ...fields, campaign: e.target.value })}
              className="h-8 text-sm"
            />
          </Label>
          <details open={LINK_UTM_FIELDS.some((f) => f !== "campaign" && fields[f]) || undefined}>
            <summary className="cursor-pointer text-xs text-muted-foreground">{copy("More options")}</summary>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {LINK_UTM_FIELDS.filter((f) => f !== "campaign").map((field) => (
                <Label key={field} className="block space-y-1 text-xs">
                  {labels[field]}
                  <Input
                    value={fields[field]}
                    maxLength={120}
                    onChange={(e) => onChange({ ...fields, [field]: e.target.value })}
                    className="h-8 text-sm"
                  />
                </Label>
              ))}
            </div>
          </details>
        </div>
      ) : null}
    </div>
  );
}
