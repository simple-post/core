"use client";

import { useState } from "react";

import { LogOut } from "lucide-react";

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
import { UserMenuLinks } from "@/components/visual/user-menu-links";
import { useFeatures } from "@/hooks/use-features";
import { useSession, authClient } from "@/lib/auth/auth-client";
import { useUiTranslation } from "@/lib/i18n/client";
import { logClientError } from "@/lib/logger/client";

export function UserMenu() {
  const { t } = useUiTranslation();
  const { data: session } = useSession();
  const teams = useFeatures().hasFeature("TEAM_WORKSPACES");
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
            {(session.user.name || !session.user.email) && (
              <p className="text-sm font-medium">
                <bdi>{session.user.name || t("user")}</bdi>
              </p>
            )}
            {session.user.email && (
              <p
                className={
                  session.user.name
                    ? "text-xs text-muted-foreground wrap-anywhere"
                    : "text-sm font-medium wrap-anywhere"
                }>
                <bdi>{session.user.email}</bdi>
              </p>
            )}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <UserMenuLinks teams={teams} billing={!selfHosted} />
        <DropdownMenuItem onClick={handleSignOut} disabled={isLoading}>
          <LogOut className="size-4 rtl:rotate-180" />
          {isLoading ? t("signingOut") : t("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
