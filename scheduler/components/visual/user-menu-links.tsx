"use client";

import { CircleHelp, Mail, Cpu, CreditCard, KeyRound, Settings2 } from "lucide-react";

import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { SectionLink as Link } from "@/components/visual/section-link";
import { docsUrl } from "@/lib/docs";
import { useUiTranslation } from "@/lib/i18n/client";

export function UserMenuLinks({ billing, teams = true }: { billing: boolean; teams?: boolean }) {
  const { t } = useUiTranslation();
  return (
    <>
      <DropdownMenuItem asChild>
        <Link href="/settings" className="flex items-center gap-2">
          <Settings2 className="h-4 w-4" />
          {t("settings")}
        </Link>
      </DropdownMenuItem>
      {!teams && (
        <DropdownMenuItem asChild>
          <Link href="/workspaces/settings#posting-slots" className="flex items-center gap-2">
            <Settings2 className="h-4 w-4" />
            {t("postingSlots")}
          </Link>
        </DropdownMenuItem>
      )}
      {billing && (
        <DropdownMenuItem asChild>
          <Link href="/billing" className="flex items-center gap-2">
            <CreditCard className="h-4 w-4" />
            {t("subscription")}
          </Link>
        </DropdownMenuItem>
      )}
      <DropdownMenuItem asChild>
        <Link href="/api-keys" className="flex items-center gap-2">
          <KeyRound className="h-4 w-4" />
          {t("apiKeys")}
        </Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <Link href="/integrations" className="flex items-center gap-2">
          <Cpu className="h-4 w-4" />
          {t("aiIntegrations")}
        </Link>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild>
        <Link href={docsUrl("/getting-started")} target="_blank" rel="noopener noreferrer">
          <CircleHelp className="size-4" />
          {t("help")}
          <span className="sr-only"> {t("opensNewTab")}</span>
        </Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <Link href="https://simplepost.social/contact/" target="_blank" rel="noopener noreferrer">
          <Mail className="size-4" />
          {t("contact")}
          <span className="sr-only"> {t("opensNewTab")}</span>
        </Link>
      </DropdownMenuItem>
    </>
  );
}
