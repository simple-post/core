"use client";

import { useState } from "react";

import Link from "next/link";

import { CircleHelp, Mail, Cpu, CreditCard, KeyRound, Settings2 } from "lucide-react";

import { useSelfHosted } from "@/components/billing/subscription-gate";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession, authClient } from "@/lib/auth/auth-client";
import { docsUrl } from "@/lib/docs";
import { useUiTranslation } from "@/lib/i18n/client";
import { logClientError } from "@/lib/logger/client";

export function UserMenu() {
  const { t } = useUiTranslation();
  const { data: session } = useSession();
  const selfHosted = useSelfHosted();
  const [isLoading, setIsLoading] = useState(false);

  const handleSignOut = async () => {
    setIsLoading(true);
    try {
      await authClient.signOut({
        fetchOptions: {
          onSuccess: () => {
            window.location.href = "/";
          },
        },
      });
    } catch (error) {
      logClientError(error, "Sign out error");
    } finally {
      setIsLoading(false);
    }
  };

  if (!session?.user) {
    return null;
  }

  const initials = (session.user.email ?? session.user.name ?? "U").charAt(0).toUpperCase();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("accountMenu")}
        className="inline-flex size-11 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring lg:size-8">
        <Avatar className="size-8 cursor-pointer">
          <AvatarImage src={session.user.image ?? undefined} alt="" />
          <AvatarFallback className="text-xs font-medium">{initials}</AvatarFallback>
        </Avatar>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <div className="flex flex-col space-y-1">
            <p className="text-sm font-medium">
              <bdi>{session.user.name || t("user")}</bdi>
            </p>
            {session.user.email && (
              <p className="text-xs text-muted-foreground wrap-anywhere">
                <bdi>{session.user.email}</bdi>
              </p>
            )}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings" className="flex items-center gap-2">
            <Settings2 className="h-4 w-4" />
            {t("settings")}
          </Link>
        </DropdownMenuItem>
        {!selfHosted && (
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
          <a href={docsUrl("/getting-started")} target="_blank" rel="noopener noreferrer">
            <CircleHelp className="size-4" />
            {t("help")}
            <span className="sr-only"> {t("opensNewTab")}</span>
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href="https://simplepost.social/contact/" target="_blank" rel="noopener noreferrer">
            <Mail className="size-4" />
            {t("contact")}
            <span className="sr-only"> {t("opensNewTab")}</span>
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={handleSignOut} disabled={isLoading}>
          {isLoading ? t("signingOut") : t("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
