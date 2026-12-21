"use client";

import { useId, useMemo, useState } from "react";

import {
  getFirstCommentMaxLength,
  hasFirstCommentPermission,
  isFirstCommentCapablePlatform,
  mapPlatformName,
} from "@simple-post/sdk/platform-names";
import { Info, MessageSquarePlus } from "lucide-react";

import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { getPlatformById } from "@/components/visual/platforms";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { AccountOptionsMap, ConnectedAccount } from "@/types";

import type { FirstCommentSettings } from "@simple-post/sdk";

const MAX_DELAY_MINUTES = 24 * 60 * 7;
const DEFAULT_DELAY_MINUTES = 15;

type DelayUnit = "minutes" | "hours";

function initialDelayUnit(delayMinutes: number): DelayUnit {
  return delayMinutes >= 60 && delayMinutes % 60 === 0 ? "hours" : "minutes";
}

export function ComposerFirstComment({
  settings,
  onChange,
  accounts,
  accountOptions,
}: {
  settings: FirstCommentSettings;
  onChange: (firstComment: FirstCommentSettings) => void;
  accounts: Pick<ConnectedAccount, "id" | "platform" | "scope">[];
  accountOptions?: AccountOptionsMap;
}) {
  const { copy, locale } = useUiCopy();
  const id = useId();
  const [unit, setUnit] = useState<DelayUnit>(() => initialDelayUnit(settings.delayMinutes));
  const [lastDelayMinutes, setLastDelayMinutes] = useState<number>(() =>
    settings.delayMinutes > 0 ? settings.delayMinutes : DEFAULT_DELAY_MINUTES,
  );

  const timing = settings.delayMinutes > 0 ? "delayed" : "immediate";
  const hours = Math.floor(settings.delayMinutes / 60);
  const minutes = settings.delayMinutes % 60;
  const split = unit === "hours";
  const { maxLength, skippedPlatforms, eligibleCount } = useMemo(() => {
    let tightest: number | undefined;
    const skipped = new Set<string>();
    let eligible = 0;

    for (const account of accounts) {
      const platform = mapPlatformName(account.platform);
      const label = getPlatformById(platform)?.name ?? platform;
      const placement = accountOptions?.[account.id]?.placement;
      const isStoryOnly = (platform === "facebook" || platform === "instagram") && placement === "story";

      if (
        !isFirstCommentCapablePlatform(platform) ||
        !hasFirstCommentPermission(platform, account.scope) ||
        isStoryOnly
      ) {
        skipped.add(label);
        continue;
      }

      eligible += 1;
      const limit = getFirstCommentMaxLength(platform);
      if (limit !== undefined && (tightest === undefined || limit < tightest)) {
        tightest = limit;
      }
    }

    return { maxLength: tightest, skippedPlatforms: [...skipped], eligibleCount: eligible };
  }, [accountOptions, accounts]);

  const trimmedLength = settings.text.trim().length;
  const overLimit = maxLength !== undefined && trimmedLength > maxLength;

  const handleTimingChange = (value: string) => {
    if (value === "immediate") {
      if (settings.delayMinutes > 0) setLastDelayMinutes(settings.delayMinutes);
      onChange({ ...settings, delayMinutes: 0 });
    } else {
      const nextMinutes = Math.min(MAX_DELAY_MINUTES, Math.max(1, lastDelayMinutes || DEFAULT_DELAY_MINUTES));
      setUnit(initialDelayUnit(nextMinutes));
      onChange({ ...settings, delayMinutes: nextMinutes });
    }
  };

  const handleDelayValueChange = (delayMinutes: number) => {
    setLastDelayMinutes(delayMinutes);
    onChange({ ...settings, delayMinutes });
  };

  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquarePlus className="h-4 w-4 shrink-0 text-primary" />
          <Label htmlFor={id} className="text-sm font-medium">
            {copy("First comment")}
          </Label>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={copy("About first comment")}
                className="text-muted-foreground transition-colors hover:text-foreground">
                <Info className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{copy("Automatically add a first comment after publishing")}</TooltipContent>
          </Tooltip>
        </div>

        <Switch
          id={id}
          checked={settings.enabled}
          onCheckedChange={(checked) => onChange({ ...settings, enabled: checked })}
        />
      </div>

      {settings.enabled ? (
        <div className="space-y-3 border-t border-border pt-3">
          <div className="space-y-1.5">
            <Textarea
              id={`${id}-text`}
              aria-label={copy("First comment text")}
              placeholder={copy("Add a link, extra context, or hashtags...")}
              value={settings.text}
              onChange={(event) => onChange({ ...settings, text: event.target.value })}
              rows={2}
              aria-invalid={overLimit}
              className="min-h-16"
            />
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                {eligibleCount === 0
                  ? copy("Selected accounts need comment permissions or don't support first comments.")
                  : skippedPlatforms.length > 0
                    ? copy("Skipped on {{platforms}}", { platforms: skippedPlatforms.join(", ") })
                    : ""}
              </span>
              {maxLength === undefined ? null : (
                <span className={`font-mono tabular-nums ${overLimit ? "text-destructive" : "text-muted-foreground"}`}>
                  {trimmedLength.toLocaleString(locale)} / {maxLength.toLocaleString(locale)}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <RadioGroup
              aria-label={copy("First comment timing")}
              value={timing}
              onValueChange={handleTimingChange}
              className="flex flex-wrap items-center gap-4">
              <div className="flex items-center space-x-2">
                <RadioGroupItem value="immediate" id={`${id}-immediate`} />
                <Label htmlFor={`${id}-immediate`} className="font-normal cursor-pointer text-sm">
                  {copy("Post immediately")}
                </Label>
              </div>
              <div className="flex items-center space-x-2">
                <RadioGroupItem value="delayed" id={`${id}-delayed`} />
                <Label htmlFor={`${id}-delayed`} className="font-normal cursor-pointer text-sm">
                  {copy("Delay after publishing")}
                </Label>
              </div>
            </RadioGroup>

            {timing === "delayed" ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <NumberInput
                  id={`${id}-delay-value`}
                  aria-label={copy("First comment delay")}
                  key={unit}
                  min={split && minutes ? 0 : 1}
                  max={split ? Math.floor((MAX_DELAY_MINUTES - minutes) / 60) : MAX_DELAY_MINUTES}
                  value={split ? hours : settings.delayMinutes}
                  onChange={(value) => handleDelayValueChange(split ? value * 60 + minutes : value)}
                  className="h-8 w-16 px-2"
                />
                <NativeSelect
                  id={`${id}-delay-unit`}
                  aria-label={copy("Delay unit")}
                  value={unit}
                  onChange={(event) => setUnit(event.target.value as DelayUnit)}
                  className="h-8 px-2 text-xs">
                  <option value="minutes">{copy("Minutes")}</option>
                  <option value="hours">{copy("Hours")}</option>
                </NativeSelect>
                {split && (
                  <label className="flex items-center gap-1 text-xs">
                    <NumberInput
                      min={hours ? 0 : 1}
                      max={Math.min(59, MAX_DELAY_MINUTES - hours * 60)}
                      value={minutes}
                      onChange={(value) => handleDelayValueChange(hours * 60 + value)}
                      className="h-8 w-14 px-2"
                    />
                    {copy("Minutes")}
                  </label>
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
