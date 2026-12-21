import { useId } from "react";

import { Info, Repeat2 } from "lucide-react";

import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { UiCopy } from "@/components/ui-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import type { RepostSettings } from "@simple-post/sdk";

export function ComposerRepost({
  settings,
  onChange,
}: {
  settings: RepostSettings;
  onChange: (repost: RepostSettings) => void;
}) {
  const { copy } = useUiCopy();
  const id = useId();
  return (
    <div className="grid grid-cols-3 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
      <div className="flex items-center gap-2">
        <Repeat2 className="h-4 w-4 shrink-0 text-primary" />
        <Label htmlFor={id} className="text-sm font-medium">
          {copy("Auto-repost")}{" "}
        </Label>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={copy("About auto-repost")}
              className="text-muted-foreground transition-colors hover:text-foreground">
              <Info className="h-3.5 w-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>{copy("Default from settings")}</TooltipContent>
        </Tooltip>
      </div>

      <div className="flex items-center justify-center gap-1.5">
        {settings.enabled ? (
          <>
            <UiCopy
              source="Delay in hours: <part1></part1>"
              components={{
                part1: (
                  <NumberInput
                    id={`${id}-delay-hours`}
                    aria-label={copy("Delay in hours")}
                    min={1}
                    max={720}
                    value={settings.delayHours}
                    onChange={(value) => onChange({ ...settings, delayHours: value })}
                    className="h-7 w-14 px-2"
                  />
                ),
              }}
            />
          </>
        ) : null}
      </div>

      <div className="flex justify-end">
        <Switch
          id={id}
          checked={settings.enabled}
          onCheckedChange={(checked) => onChange({ ...settings, enabled: checked })}
        />
      </div>
    </div>
  );
}
