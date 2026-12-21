import { Loader2 } from "lucide-react";

import { HelpLink } from "@/components/help-link";
import { PlatformIcon } from "@/components/platform-icons";
import { type SocialPlatform } from "@/components/visual/platforms";
import { useUiTranslation } from "@/lib/i18n/client";
import { platformDescriptionKey } from "@/lib/i18n/platform-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

export function AccountPlatformPicker({
  platforms,
  onSelect,
  connectingPlatform,
  onOpenLink,
}: {
  platforms: readonly SocialPlatform[];
  onSelect: (id: string) => void;
  connectingPlatform?: string;
  onOpenLink?: (url: string) => void;
}) {
  const { t } = useUiTranslation();
  return (
    <section
      id="connect-platforms"
      aria-labelledby="connect-platforms-title"
      className="simplepost-visual mb-6 rounded-2xl border border-border bg-card p-5">
      <h2 id="connect-platforms-title" className="text-xl font-semibold tracking-tight">
        {t("newAccount")}
      </h2>
      <p className="mt-1 mb-3 text-sm text-muted-foreground">{t("pickPlatformToConnect")}</p>
      <HelpLink path="/accounts#platform-requirements" onOpen={onOpenLink}>
        {t("checkPlatformRequirements")}
      </HelpLink>
      <div className="mt-4">
        <AccountPlatformChoices platforms={platforms} connectingPlatform={connectingPlatform} onSelect={onSelect} />
      </div>
    </section>
  );
}

export function AccountPlatformChoices({
  platforms,
  onSelect,
  connectingPlatform,
}: {
  platforms: readonly SocialPlatform[];
  onSelect: (id: string) => void;
  connectingPlatform?: string;
}) {
  const { copy } = useUiCopy();
  const { t } = useUiTranslation();
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {platforms.map((platform) => {
        const description = platformDescriptionKey(platform.id);
        const connecting = connectingPlatform === platform.id;
        return (
          <button
            key={platform.id}
            type="button"
            disabled={Boolean(connectingPlatform)}
            onClick={() => onSelect(platform.id)}
            className={cn(
              "flex items-center gap-4 p-4 rounded-xl border border-border bg-card enabled:hover:border-primary/40 enabled:hover:bg-secondary transition-colors text-start enabled:cursor-pointer",
              connecting && "border-primary/40 bg-secondary",
              connectingPlatform && !connecting && "opacity-50",
            )}>
            <div
              className={`flex h-11 w-11 items-center justify-center rounded-lg flex-shrink-0 ${
                platform.id === "youtube" ? "bg-white text-red-600" : `${platform.color} text-white`
              }`}>
              {connecting ? (
                <Loader2 aria-hidden="true" className="size-5 motion-safe:animate-spin" />
              ) : (
                <PlatformIcon platform={platform.id} className="!h-8 !w-8" />
              )}
            </div>
            <div className="min-w-0">
              <h4 className="font-medium text-sm text-foreground truncate">{platform.name}</h4>
              <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                {connecting
                  ? t("connecting")
                  : platform.id === "telegram"
                    ? copy("Bot token and chat ID required")
                    : description
                      ? t(description)
                      : platform.description}
              </p>
            </div>
          </button>
        );
      })}
    </div>
  );
}
