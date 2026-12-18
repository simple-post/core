"use client";

import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { Feature } from "@prisma/client";
import { useQueryClient } from "@tanstack/react-query";
import { Repeat2 } from "lucide-react";
import { toast } from "sonner";

import { HelpLink } from "@/components/help-link";
import { Navbar } from "@/components/navbar";
import { SetupReminderPreference } from "@/components/onboarding/setup-reminder-preference";
import { PartnerSettingsLink } from "@/components/partner-library";
import { createSlotRows, PostingSlotsSection, type PostingSlotRow } from "@/components/posting-slots-settings";
import { SchedulingSettings } from "@/components/scheduling/scheduling-settings";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { usePostingSlots, useUpdatePostingSlots } from "@/hooks/use-posting-slots";
import { useRepostSettings, useUpdateRepostSettings } from "@/hooks/use-repost-settings";
import { useUiTranslation } from "@/lib/i18n/client";
import { logClientError } from "@/lib/logger/client";

const MIN_DELAY_HOURS = 1;
const MAX_DELAY_HOURS = 720;

function clampDelayHours(value: number) {
  if (!Number.isFinite(value)) return 12;
  return Math.min(MAX_DELAY_HOURS, Math.max(MIN_DELAY_HOURS, Math.round(value)));
}

function RepostDefaultsSection({
  enabled,
  setEnabled,
  delayHours,
  setDelayHours,
  disabled,
}: {
  enabled: boolean;
  setEnabled: (value: boolean) => void;
  delayHours: number;
  setDelayHours: Dispatch<SetStateAction<number>>;
  disabled: boolean;
}) {
  const { t } = useUiTranslation();
  return (
    <section className="rounded-xl border border-border bg-card p-4 animate-reveal animate-reveal-delay-1">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <Repeat2 className="h-4 w-4 text-primary" />
          <h2 id="auto-repost-label" className="text-sm font-semibold text-foreground">
            {t("automaticReposts")}
          </h2>
        </div>
        <Switch
          id="auto-repost-enabled"
          aria-labelledby="auto-repost-label"
          checked={enabled}
          disabled={disabled}
          onCheckedChange={setEnabled}
        />
      </div>

      <p className="mt-1.5 text-xs text-muted-foreground">{t("repostDefaults")}</p>

      {enabled ? (
        <div className="mt-3 flex items-center gap-2">
          <Label htmlFor="repost-delay-hours" className="text-sm font-medium">
            {t("repostDelayHours")}
          </Label>
          <NumberInput
            id="repost-delay-hours"
            min={MIN_DELAY_HOURS}
            max={MAX_DELAY_HOURS}
            value={delayHours}
            disabled={disabled}
            onChange={setDelayHours}
            className="h-8 w-16 px-2"
          />
        </div>
      ) : null}
    </section>
  );
}

export default function SettingsPage() {
  const { t } = useUiTranslation();
  const readOnly = useWorkspaceReadOnly();
  const queryClient = useQueryClient();
  const { hasFeature } = useFeatures();
  const bigBang = hasFeature(Feature.BIGBANG);
  const { data: settings, isLoading } = useRepostSettings();
  const updateSettings = useUpdateRepostSettings();
  const { data: savedSlots, isLoading: slotsLoading } = usePostingSlots();
  const updateSlots = useUpdatePostingSlots();
  const [enabled, setEnabled] = useState(false);
  const [delayHours, setDelayHours] = useState(12);
  const [slots, setSlots] = useState<PostingSlotRow[]>([]);

  useEffect(() => {
    if (!settings) return;
    setEnabled(settings.enabled);
    setDelayHours(settings.delayHours);
  }, [settings]);

  useEffect(() => {
    if (!savedSlots) return;
    setSlots(createSlotRows(savedSlots));
  }, [savedSlots]);

  const disabled = readOnly || isLoading || slotsLoading || updateSettings.isPending || updateSlots.isPending;
  const saving = updateSettings.isPending || updateSlots.isPending;

  const handleSave = async () => {
    try {
      const [saved, savedSlotList] = await Promise.all([
        updateSettings.mutateAsync({
          enabled,
          delayHours: clampDelayHours(delayHours),
        }),
        // Rows the user never gave a time can't be saved; drop them silently.
        updateSlots.mutateAsync(
          slots.filter((slot) => slot.time.length > 0).map(({ time, weekdays }) => ({ time, weekdays })),
        ),
      ]);
      setEnabled(saved.enabled);
      setDelayHours(saved.delayHours);
      setSlots(createSlotRows(savedSlotList));
      // Scoped slot lists and next-slot suggestions are cached separately from the general slots.
      if (bigBang) void queryClient.invalidateQueries({ queryKey: ["posting-slots"] });
      toast.success(t("settingsSaved"));
    } catch (error) {
      logClientError(error, "Failed to save settings");
      toast.error(t("settingsSaveFailed"));
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-3xl mx-auto px-[clamp(18px,4vw,48px)] py-6 space-y-5">
        <div className="animate-reveal">
          <div className="flex items-center gap-3">
            <div className="section-kicker !mb-0">
              <span className="section-kicker-dot" />
              <span className="section-kicker-label">{t("account")}</span>
            </div>
            <span className="h-3 w-px bg-border" />
            <h1 className="text-xl font-semibold tracking-[-0.025em] text-foreground">
              <span className="text-primary">{t("settings")}</span>
            </h1>
          </div>
        </div>

        <PartnerSettingsLink />
        <HelpLink path="/scheduling#automatic-reposts">{t("automaticRepostHelp")}</HelpLink>
        <RepostDefaultsSection
          enabled={enabled}
          setEnabled={setEnabled}
          delayHours={delayHours}
          setDelayHours={setDelayHours}
          disabled={disabled}
        />

        <HelpLink path="/scheduling#calendar-and-posting-slots">{t("postingSlotHelp")}</HelpLink>
        <PostingSlotsSection slots={slots} onChange={setSlots} disabled={disabled} />
        {bigBang && <SchedulingSettings workspaceId={null} canEdit={!readOnly} variant="page" includeGeneral={false} />}
        {!readOnly && (
          <>
            <SetupReminderPreference />
            <div className="flex justify-center">
              <Button onClick={handleSave} disabled={disabled}>
                {saving ? t("saving") : t("saveSettings")}
              </Button>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
